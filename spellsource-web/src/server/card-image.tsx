import fs from "node:fs/promises";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { getArtById } from "../pages/api/art/[...name]";
import { graphqlHost } from "../lib/config";
import { getS3Object } from "../lib/s3-storage";
import { CARD_WIDTH, CARD_HEIGHT, SPELL_PORTRAIT, isSpellPortrait, LargeCardFace, type FaceCard } from "../lib/card-face/large-card";

async function resolvePortraitPngBuffer(named: string | undefined): Promise<Buffer | null> {
  if (!named || !named.trim()) named = "Selkie";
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

export const CARD_IMAGE_SCALE = 4;
export const CARD_IMAGE_WIDTH = CARD_WIDTH * CARD_IMAGE_SCALE;
export const CARD_IMAGE_HEIGHT = CARD_HEIGHT * CARD_IMAGE_SCALE;

export async function renderCardImage(card: FaceCard, embeddedArt?: string) {
  const portrait = isSpellPortrait(card) ? await fs.readFile(path.join(process.cwd(), "public", SPELL_PORTRAIT)) : await resolvePortraitPngBuffer(embeddedArt ? (embeddedArt.startsWith("data:image/png;base64,") ? embeddedArt : "data:image/png;base64," + embeddedArt) : card.art?.sprite?.named);
  const safePortrait = portrait
    ? await sharp(portrait, { limitInputPixels: 16_777_216 })
        .png()
        .toBuffer({ resolveWithObject: true })
        .catch(() => null)
    : null;
  const svg = renderToStaticMarkup(<LargeCardFace card={card} scale={CARD_IMAGE_SCALE} portrait={safePortrait ? "data:image/png;base64," + safePortrait.data.toString("base64") : null} portraitSize={safePortrait ? [safePortrait.info.width, safePortrait.info.height] : undefined} />);
  return sharp(Buffer.from(svg)).png().toBuffer();
}
