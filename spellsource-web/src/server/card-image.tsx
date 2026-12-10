import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { getArtById } from "../pages/api/art/[...name]";
import { graphqlHost } from "../lib/config";
import { getS3Object } from "../lib/s3-storage";
import type { AuthoringCardDesc } from "../lib/authoring-types";
import { requestHandPng } from "./native-hand-worker";
import { handEntity } from "../lib/card-face/hand-entity";

async function resolvePortraitPngBuffer(named: string | undefined): Promise<Buffer | null> {
  if (!named || !named.trim()) return null;
  const trimmed = named.trim();

  if (trimmed.startsWith("data:image/png;base64,")) {
    return Buffer.from(trimmed.slice("data:image/png;base64,".length), "base64");
  }

  // Content-addressed /art/<sha256>.png or /api/art/generated/<sha256>
  const hashMatch = trimmed.match(/^\/art\/([0-9a-f]{64})\.png$/i) || trimmed.match(/^\/api\/art\/generated\/([0-9a-f]{64})(?:\.png)?$/i) || trimmed.match(/^([0-9a-f]{64})$/i);

  if (hashMatch) {
    const sha256 = hashMatch[1].toLowerCase();
    // 1. Try upstream GraphQL / Spellsource server /art/:hash.png
    const candidates = [`${graphqlHost.replace(/\/+$/, "")}/art/${sha256}.png`, process.env.SPELLSOURCE_SERVER_HTTP_URL ? `${process.env.SPELLSOURCE_SERVER_HTTP_URL.replace(/\/+$/, "")}/art/${sha256}.png` : null].filter((u): u is string => Boolean(u));

    for (const url of candidates) {
      try {
        const resp = await fetch(url);
        if (resp.ok) {
          return Buffer.from(await resp.arrayBuffer());
        }
      } catch {
        // Continue to S3 fallback
      }
    }

    // 2. Try S3 storage directly
    try {
      const s3 = await getS3Object({ key: `sha256/${sha256}.png` });
      return s3.body;
    } catch {
      try {
        const s3Gen = await getS3Object({ key: `images/generated/${sha256}` });
        return s3Gen.body;
      } catch {
        return null;
      }
    }
  }

  // Named sprites resolve against the packaged local index. Absolute art links from
  // these hosts are handled by their catalogue path, never by fetching user URLs.
  if (/^https?:\/\//i.test(trimmed)) {
    const url = new URL(trimmed);
    if (!["spellsource.com", "playspellsource.com"].includes(url.hostname)) return null;
    return resolvePortraitPngBuffer(url.pathname);
  }
  if (trimmed.startsWith("/api/art/")) {
    return resolvePortraitPngBuffer(decodeURIComponent(trimmed.slice("/api/art/".length)));
  }

  // Static catalog sprite lookup on disk
  try {
    const artIndex = await getArtById();
    const def = artIndex[trimmed];
    if (def?.src) {
      const fullPath = path.join(process.cwd(), "public", def.src.replace(/^\/+/, ""));
      return await fs.readFile(fullPath);
    }
  } catch {
    // Ignore missing static sprite
  }

  return null;
}

// Preserve the public social/MCP image dimensions. The native hand keeps its
// own aspect ratio, with transparent margins on the social canvas.
export const CARD_IMAGE_WIDTH = 408;
export const CARD_IMAGE_HEIGHT = 632;

export class PreviewInputError extends Error {}
const ready = new Map<string, Buffer>();
const active = new Map<string, Promise<Buffer>>();
let cacheBytes = 0;

function checkParticleHierarchy(json: string) {
  if (typeof json !== "string" || json.length > 1_000_000) throw new PreviewInputError("Particle hierarchy is too large.");
  let spec;
  try {
    spec = JSON.parse(json);
  } catch {
    throw new PreviewInputError("Invalid particle hierarchy.");
  }
  if (!spec?.root || typeof spec.root !== "object") throw new PreviewInputError("Missing particle root.");
  let nodes = 0,
    particles = 0;
  const visit = (node: any, depth: number) => {
    if (!node || depth > 10 || ++nodes > 100) throw new PreviewInputError("Too many particle nodes.");
    if (node.particleSystem) particles += Math.max(0, Number(node.particleSystem.main?.maxParticles ?? 1000));
    if (!Number.isFinite(particles) || particles > 8192) throw new PreviewInputError("Too many particles.");
    if (node.children && !Array.isArray(node.children)) throw new PreviewInputError("Invalid particle children.");
    (node.children ?? []).forEach((child: unknown) => visit(child, depth + 1));
  };
  visit(spec.root, 0);
  if (!Array.isArray(spec.inlineTextures ?? []) || (spec.inlineTextures?.length ?? 0) > 8) throw new PreviewInputError("Too many particle textures.");
  // The native binding accepts sheets both in the top-level collection and in
  // individual sprite references. Bound the decoded textures and frame count
  // across both forms before passing the hierarchy to Unity.
  let textures = 0;
  let frames = 0;
  const checkSheets = (value: unknown, depth: number) => {
    if (!value || typeof value !== "object") return;
    if (depth > 32) throw new PreviewInputError("Particle configuration is too deeply nested.");
    const sheet = value as Record<string, unknown>;
    if (sheet.base64Png) {
      if (typeof sheet.base64Png !== "string" || ++textures > 8) throw new PreviewInputError("Too many particle textures.");
      const png = Buffer.from(sheet.base64Png.replace(/^data:image\/png;base64,/, ""), "base64");
      if (png.length < 24 || !png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw new PreviewInputError("Invalid particle texture.");
      const width = png.readUInt32BE(16),
        height = png.readUInt32BE(20);
      const cols = Number(sheet.gridCols || 1),
        rows = Number(sheet.gridRows || 1);
      if (!Number.isSafeInteger(cols) || !Number.isSafeInteger(rows) || cols < 1 || rows < 1 || cols > width || rows > height || width * height > 1024 * 1024) throw new PreviewInputError("Invalid particle sheet dimensions.");
      frames += cols * rows;
      if (frames > 512) throw new PreviewInputError("Too many particle frames.");
    }
    for (const child of Object.values(sheet)) checkSheets(child, depth + 1);
  };
  checkSheets(spec, 0);
}

async function produce(card: AuthoringCardDesc, embeddedArt?: string, portraitOnly = false) {
  const entity = handEntity(card);
  const named = entity.art.sprite?.named;
  let spritePng: string | undefined;
  if (entity.art.particleHierarchyJson) checkParticleHierarchy(entity.art.particleHierarchyJson);
  // Resolve only supported content-addressed assets. Built-ins resolve through
  // Unity's own CardAssetsProfile. Never pass an external URL to the worker.
  if (entity.art.sprite && (embeddedArt || /^(?:data:|https?:|\/|[a-f0-9]{64}$)/i.test(named ?? ""))) {
    const bytes = await resolvePortraitPngBuffer(embeddedArt ? (embeddedArt.startsWith("data:") ? embeddedArt : "data:image/png;base64," + embeddedArt) : named);
    if (!bytes) throw new PreviewInputError("Card artwork is unavailable.");
    const png = await sharp(bytes, { limitInputPixels: 1024 * 1024 })
      .png()
      .toBuffer();
    spritePng = png.toString("base64");
    entity.art.sprite = { named: "/art/" + createHash("sha256").update(png).digest("hex") + ".png" };
  } else if (embeddedArt && entity.cardType !== "SPELL" && entity.cardType !== "HERO_POWER") {
    const bytes = Buffer.from(embeddedArt.replace(/^data:image\/png;base64,/, ""), "base64");
    const png = await sharp(bytes, { limitInputPixels: 1024 * 1024 })
      .png()
      .toBuffer();
    spritePng = png.toString("base64");
    entity.art.sprite = { named: "/art/" + createHash("sha256").update(png).digest("hex") + ".png" };
  }
  const bytes = await requestHandPng(JSON.stringify({ entity, spritePng, portraitOnly }));
  if (portraitOnly) return sharp(bytes, { limitInputPixels: 4_000_000 }).resize(96, 96, { fit: "contain", kernel: "nearest", background: "transparent" }).png().toBuffer();
  return sharp(bytes, { limitInputPixels: 4_000_000 }).resize(CARD_IMAGE_WIDTH, CARD_IMAGE_HEIGHT, { fit: "contain", background: "transparent" }).png().toBuffer();
}

export async function renderCardImage(card: AuthoringCardDesc, embeddedArt?: string, portraitOnly = false) {
  const body = JSON.stringify([handEntity(card), embeddedArt ?? "", portraitOnly]);
  if (body.length > 3_000_000) throw new PreviewInputError("Card artwork exceeds the preview limit.");
  const key = createHash("sha256").update(body).digest("hex");
  const cached = ready.get(key);
  if (cached) {
    ready.delete(key);
    ready.set(key, cached);
    return cached;
  }
  const ongoing = active.get(key);
  if (ongoing) return ongoing;
  if (active.size >= 64) throw new Error("The hand renderer is busy.");
  const result = produce(card, embeddedArt, portraitOnly)
    .then((png) => {
      ready.set(key, png);
      cacheBytes += png.byteLength;
      while (cacheBytes > 32 * 1024 * 1024 && ready.size) {
        const oldest = ready.keys().next().value!;
        cacheBytes -= ready.get(oldest)!.byteLength;
        ready.delete(oldest);
      }
      return png;
    })
    .finally(() => active.delete(key));
  active.set(key, result);
  return result;
}
