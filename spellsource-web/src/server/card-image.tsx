import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { getArtById } from "../pages/api/art/[...name]";
import { decodePngDataUrlOrBase64, pngDimensions } from "../lib/png-dimensions";
import { readContentAddressedArt } from "../lib/s3-storage";
import type { AuthoringCardDesc } from "../lib/authoring-types";
import { requestHandPng } from "./native-hand-worker";
import { handEntity } from "../lib/card-face/hand-entity";
import { getServerConfig } from "./config";

async function resolvePortraitPngBuffer(named: string | undefined): Promise<Buffer | null> {
  if (!named || !named.trim()) return null;
  const trimmed = named.trim();

  if (trimmed.startsWith("data:image/png;base64,")) {
    return decodePngDataUrlOrBase64(trimmed);
  }

  // Content-addressed /art/<sha256>.png or /api/art/generated/<sha256>
  const hashMatch = trimmed.match(/^\/art\/([0-9a-f]{64})\.png$/i) || trimmed.match(/^\/api\/art\/generated\/([0-9a-f]{64})(?:\.png)?$/i) || trimmed.match(/^([0-9a-f]{64})$/i);

  if (hashMatch) {
    const sha256 = hashMatch[1].toLowerCase();
    const cfg = getServerConfig();
    const candidates = [
      `${cfg.graphqlHost.replace(/\/+$/, "")}/art/${sha256}.png`,
      cfg.authoring.spellsourceServerHttpUrl
        ? `${cfg.authoring.spellsourceServerHttpUrl.replace(/\/+$/, "")}/art/${sha256}.png`
        : "",
    ].filter(Boolean);
    const resolved = await readContentAddressedArt(sha256, {
      includeLegacyKey: true,
      upstreamFirst: true,
      upstreamFallbackUrls: candidates,
    });
    return resolved?.status === "ok" ? resolved.body : null;
  }

  // Named sprites resolve against the packaged local index. Absolute art links from
  // spellsource.com are handled by their catalogue path, never by fetching user URLs.
  if (/^https?:\/\//i.test(trimmed)) {
    const url = new URL(trimmed);
    if (url.hostname !== "spellsource.com") return null;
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
      let width: number;
      let height: number;
      try {
        ({ width, height } = pngDimensions(decodePngDataUrlOrBase64(sheet.base64Png)));
      } catch {
        throw new PreviewInputError("Invalid particle texture.");
      }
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

function checkCardLayoutJson(json: string): Record<string, unknown> {
  if (typeof json !== "string" || json.length > 524_288) {
    throw new PreviewInputError("Card layout JSON is too large.");
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new PreviewInputError("Invalid card layout JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PreviewInputError("Card layout JSON must be an object.");
  }
  const size = parsed.cardSize as { width?: unknown; height?: unknown } | undefined;
  if (size && typeof size === "object") {
    const w = Number(size.width);
    const h = Number(size.height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 32 || w > 512 || h < 32 || h > 512) {
      throw new PreviewInputError("Card layout cardSize must be between 32 and 512.");
    }
  }
  if (parsed.trayIcons !== undefined) {
    if (!Array.isArray(parsed.trayIcons) || parsed.trayIcons.length > 24) {
      throw new PreviewInputError("Card layout trayIcons must be an array of at most 24 items.");
    }
  }
  if (parsed.proceduralSprites !== undefined) {
    if (!Array.isArray(parsed.proceduralSprites) || parsed.proceduralSprites.length > 8) {
      throw new PreviewInputError("Card layout proceduralSprites must be an array of at most 8 items.");
    }
  }
  if (parsed.inlineTextures !== undefined) {
    if (!Array.isArray(parsed.inlineTextures) || parsed.inlineTextures.length > 8) {
      throw new PreviewInputError("Card layout inlineTextures must be an array of at most 8 items.");
    }
  }
  return parsed;
}

function collectLayoutContentAddressedSprites(parsed: Record<string, unknown>): string[] {
  const refs = new Set<string>();
  const maybeAdd = (val: unknown) => {
    if (typeof val !== "string") return;
    const trimmed = val.trim();
    if (/^(?:\/art\/[0-9a-f]{64}\.png|\/api\/art\/generated\/[0-9a-f]{64}(?:\.png)?|[0-9a-f]{64})$/i.test(trimmed)) {
      refs.add(trimmed);
    }
  };

  maybeAdd(parsed.baseCardSprite);
  maybeAdd(parsed.battlefieldCardSprite);
  if (parsed.baseCard && typeof parsed.baseCard === "object") {
    maybeAdd((parsed.baseCard as Record<string, unknown>).sprite);
  }
  if (parsed.elements && typeof parsed.elements === "object") {
    for (const el of Object.values(parsed.elements as Record<string, unknown>)) {
      if (el && typeof el === "object") {
        maybeAdd((el as Record<string, unknown>).sprite);
        const eff = (el as Record<string, unknown>).effect;
        if (eff && typeof eff === "object") {
          maybeAdd((eff as Record<string, unknown>).clip);
          maybeAdd((eff as Record<string, unknown>).sprite);
        }
      }
    }
  }
  if (Array.isArray(parsed.trayIcons)) {
    for (const item of parsed.trayIcons) {
      if (typeof item === "string") maybeAdd(item);
      else if (item && typeof item === "object") {
        maybeAdd((item as Record<string, unknown>).sprite);
        maybeAdd((item as Record<string, unknown>).icon);
      }
    }
  }
  if (parsed.badgeEffects && typeof parsed.badgeEffects === "object") {
    for (const eff of Object.values(parsed.badgeEffects as Record<string, unknown>)) {
      if (eff && typeof eff === "object") {
        maybeAdd((eff as Record<string, unknown>).clip);
        maybeAdd((eff as Record<string, unknown>).sprite);
      }
    }
  }
  return [...refs].slice(0, 16);
}

async function resolveAndNormalizePng(source: string): Promise<{ base64: string; named: string }> {
  const bytes = await resolvePortraitPngBuffer(source);
  if (!bytes) throw new PreviewInputError("Card artwork is unavailable.");
  const png = await sharp(bytes, { limitInputPixels: 1024 * 1024 })
    .png()
    .toBuffer();
  return {
    base64: png.toString("base64"),
    named: "/art/" + createHash("sha256").update(png).digest("hex") + ".png",
  };
}

async function produce(card: AuthoringCardDesc, embeddedArt?: string, portraitOnly = false) {
  const entity = handEntity(card);
  const named = entity.art.sprite?.named;
  const cardNamed = entity.art.cardSprite?.named;
  let spritePng: string | undefined;
  let cardSpritePng: string | undefined;
  const extraSprites: Record<string, string> = {};
  if (entity.art.particleHierarchyJson) checkParticleHierarchy(entity.art.particleHierarchyJson);
  if (entity.art.cardLayoutJson) {
    const parsedLayout = checkCardLayoutJson(entity.art.cardLayoutJson);
    for (const spriteRef of collectLayoutContentAddressedSprites(parsedLayout)) {
      const resolved = await resolveAndNormalizePng(spriteRef);
      extraSprites[spriteRef] = resolved.base64;
      extraSprites[resolved.named] = resolved.base64;
    }
  }
  // Resolve only supported content-addressed assets. Built-ins resolve through
  // Unity's own CardAssetsProfile. Never pass an external URL to the worker.
  if (entity.art.cardSprite && /^(?:data:|https?:|\/|[a-f0-9]{64}$)/i.test(cardNamed ?? "")) {
    const resolved = await resolveAndNormalizePng(cardNamed!);
    cardSpritePng = resolved.base64;
    entity.art.cardSprite = { ...entity.art.cardSprite, named: resolved.named };
  }
  if (entity.art.sprite && (embeddedArt || /^(?:data:|https?:|\/|[a-f0-9]{64}$)/i.test(named ?? ""))) {
    const source = embeddedArt
      ? embeddedArt.startsWith("data:")
        ? embeddedArt
        : "data:image/png;base64," + embeddedArt
      : named!;
    const resolved = await resolveAndNormalizePng(source);
    spritePng = resolved.base64;
    entity.art.sprite = { ...entity.art.sprite, named: resolved.named };
  } else if (embeddedArt) {
    const bytes = decodePngDataUrlOrBase64(embeddedArt);
    const png = await sharp(bytes, { limitInputPixels: 1024 * 1024 })
      .png()
      .toBuffer();
    spritePng = png.toString("base64");
    entity.art.sprite = { named: "/art/" + createHash("sha256").update(png).digest("hex") + ".png" };
  }
  const bytes = await requestHandPng(
    JSON.stringify({
      entity,
      spritePng,
      ...(cardSpritePng ? { cardSpritePng } : {}),
      ...(Object.keys(extraSprites).length > 0 ? { extraSprites } : {}),
      portraitOnly,
    })
  );
  if (portraitOnly) return sharp(bytes, { limitInputPixels: 4_000_000 }).resize(96, 96, { fit: "contain", kernel: "nearest", background: "transparent" }).png().toBuffer();
  // Keep the framebuffer grid intact. The browser performs the single nearest-neighbor
  // scaling step at the final physical display size.
  return bytes;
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
