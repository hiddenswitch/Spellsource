import fs from "fs/promises";
import path from "path";
import type { NextApiRequest, NextApiResponse } from "next";
import sharp from "sharp";
import type { AuthoringCardDesc } from "../../../lib/authoring-types";
import { graphqlHost } from "../../../lib/config";
import { getS3Object } from "../../../lib/s3-storage";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { getArtById } from "../art/[...name]";
import { getSessionDirect } from "../auth/[...nextauth]";

const HERO_CLASS_PALETTES: Record<
  string,
  { frame: string; trim: string; bgTop: string; bgBottom: string }
> = {
  BLUE: { frame: "#284c8f", trim: "#7ab4ff", bgTop: "#152347", bgBottom: "#0c1226" },
  RED: { frame: "#8c2626", trim: "#ff8c7a", bgTop: "#451418", bgBottom: "#1e090c" },
  GREEN: { frame: "#286e41", trim: "#80e5a3", bgTop: "#143822", bgBottom: "#0b1c12" },
  GOLD: { frame: "#94711f", trim: "#ffd97d", bgTop: "#423210", bgBottom: "#1c1507" },
  PURPLE: { frame: "#5e2d89", trim: "#c694ff", bgTop: "#2c1542", bgBottom: "#140a20" },
  RUST: { frame: "#824024", trim: "#f5a77f", bgTop: "#3d1d10", bgBottom: "#1c0d07" },
  COPPER: { frame: "#7d4e2d", trim: "#fab982", bgTop: "#382214", bgBottom: "#180f09" },
  ANY: { frame: "#49506b", trim: "#c5cde8", bgTop: "#232738", bgBottom: "#11131d" },
};

const RARITY_COLORS: Record<string, string> = {
  FREE: "#8b93ad",
  COMMON: "#dfe5f7",
  RARE: "#3b82f6",
  EPIC: "#a855f7",
  LEGENDARY: "#f59e0b",
};

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wrapTextLines(raw: string, maxCharsPerLine: number, maxLines: number): string[] {
  const cleaned = raw.replace(/\[([^\]]+)\]/g, "$1").replace(/<[^>]+>/g, "").trim();
  if (!cleaned) return [];
  const words = cleaned.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(
      current.length > maxCharsPerLine ? `${current.slice(0, maxCharsPerLine - 1)}…` : current
    );
  }
  return lines;
}

async function resolvePortraitPngBuffer(named: string | undefined): Promise<Buffer | null> {
  if (!named || !named.trim()) return null;
  const trimmed = named.trim();

  if (trimmed.startsWith("data:image/png;base64,")) {
    return Buffer.from(trimmed.slice("data:image/png;base64,".length), "base64");
  }

  // Content-addressed /art/<sha256>.png or /api/art/generated/<sha256>
  const hashMatch =
    trimmed.match(/^\/art\/([0-9a-f]{64})\.png$/i) ||
    trimmed.match(/^\/api\/art\/generated\/([0-9a-f]{64})(?:\.png)?$/i) ||
    trimmed.match(/^([0-9a-f]{64})$/i);

  if (hashMatch) {
    const sha256 = hashMatch[1].toLowerCase();
    // 1. Try upstream GraphQL / Spellsource server /art/:hash.png
    const candidates = [
      `${graphqlHost.replace(/\/+$/, "")}/art/${sha256}.png`,
      process.env.SPELLSOURCE_SERVER_HTTP_URL
        ? `${process.env.SPELLSOURCE_SERVER_HTTP_URL.replace(/\/+$/, "")}/art/${sha256}.png`
        : null,
    ].filter((u): u is string => Boolean(u));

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

  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      const resp = await fetch(trimmed);
      if (resp.ok) return Buffer.from(await resp.arrayBuffer());
    } catch {
      return null;
    }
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

export async function renderWholeCardPng(cardDesc: AuthoringCardDesc, cardId: string): Promise<Buffer> {
  const heroClass = String(cardDesc.heroClass || "ANY").toUpperCase();
  const palette = HERO_CLASS_PALETTES[heroClass] ?? HERO_CLASS_PALETTES.ANY;
  const cardType = String(cardDesc.type || "MINION").toUpperCase();
  const rarity = String(cardDesc.rarity || "COMMON").toUpperCase();
  const rarityColor = RARITY_COLORS[rarity] ?? RARITY_COLORS.COMMON;

  const name = cardDesc.name || cardId;
  const mana = cardDesc.baseManaCost ?? 0;
  const attack = cardDesc.baseAttack ?? cardDesc.damage;
  const hp = cardDesc.baseHp ?? cardDesc.durability;
  const showLeftBadge = cardType === "MINION" || cardType === "WEAPON";
  const showRightBadge = cardType === "MINION" || cardType === "WEAPON" || cardType === "HERO";

  const descLines = wrapTextLines(cardDesc.description || "", 34, 5);
  const subtitle = [cardDesc.race, cardType].filter(Boolean).join(" • ");

  const svgFrame = `
<svg width="600" height="840" viewBox="0 0 600 840" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${palette.bgTop}" />
      <stop offset="100%" stop-color="${palette.bgBottom}" />
    </linearGradient>
    <linearGradient id="frameGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${palette.frame}" />
      <stop offset="100%" stop-color="#191d2e" />
    </linearGradient>
  </defs>

  <!-- Outer Backdrop -->
  <rect x="0" y="0" width="600" height="840" rx="34" fill="#0b0d17" />
  <rect x="18" y="18" width="564" height="804" rx="28" fill="url(#frameGrad)" stroke="${palette.trim}" stroke-width="4" />
  <rect x="34" y="34" width="532" height="772" rx="22" fill="url(#bgGrad)" stroke="#2c3354" stroke-width="2" />

  <!-- Portrait Window -->
  <rect x="96" y="76" width="408" height="328" rx="18" fill="#090b14" stroke="${palette.trim}" stroke-width="3" />

  <!-- Name Ribbon -->
  <rect x="64" y="420" width="472" height="62" rx="14" fill="#181c30" stroke="${palette.trim}" stroke-width="2.5" />
  <text x="300" y="460" text-anchor="middle" fill="#f7f8fc" font-family="DejaVu Sans, Arial, sans-serif" font-size="27" font-weight="700">${escapeXml(
    name.length > 26 ? `${name.slice(0, 25)}…` : name
  )}</text>

  <!-- Rarity Gem -->
  <polygon points="300,398 318,414 300,430 282,414" fill="${rarityColor}" stroke="#ffffff" stroke-width="2" />

  <!-- Rules Text Box -->
  <rect x="76" y="500" width="448" height="214" rx="14" fill="#ebe5d5" stroke="#8e7f63" stroke-width="3" />
  ${descLines
    .map(
      (line, idx) =>
        `<text x="300" y="${
          556 + idx * 32 - Math.max(0, descLines.length - 3) * 8
        }" text-anchor="middle" fill="#1b1916" font-family="DejaVu Sans, Arial, sans-serif" font-size="22" font-weight="600">${escapeXml(
          line
        )}</text>`
    )
    .join("\n  ")}

  <!-- Type / Tribe Plaque -->
  <rect x="180" y="728" width="240" height="38" rx="10" fill="#181c30" stroke="${palette.trim}" stroke-width="2" />
  <text x="300" y="754" text-anchor="middle" fill="#fab982" font-family="DejaVu Sans, Arial, sans-serif" font-size="17" font-weight="700" letter-spacing="1.5">${escapeXml(
    subtitle
  )}</text>

  <!-- Mana Crystal (Upper Left) -->
  <circle cx="78" cy="78" r="48" fill="#1d4ed8" stroke="#93c5fd" stroke-width="4" />
  <text x="78" y="95" text-anchor="middle" fill="#ffffff" font-family="DejaVu Sans, Arial, sans-serif" font-size="48" font-weight="800">${escapeXml(
    String(mana)
  )}</text>

  ${
    showLeftBadge
      ? `<!-- Attack / Damage Badge (Lower Left) -->
  <circle cx="82" cy="756" r="48" fill="#b45309" stroke="#fcd34d" stroke-width="4" />
  <text x="82" y="773" text-anchor="middle" fill="#ffffff" font-family="DejaVu Sans, Arial, sans-serif" font-size="46" font-weight="800">${escapeXml(
    String(attack ?? 0)
  )}</text>`
      : ""
  }

  ${
    showRightBadge
      ? `<!-- Health / Durability Badge (Lower Right) -->
  <circle cx="518" cy="756" r="48" fill="#b91c1c" stroke="#fca5a5" stroke-width="4" />
  <text x="518" y="773" text-anchor="middle" fill="#ffffff" font-family="DejaVu Sans, Arial, sans-serif" font-size="46" font-weight="800">${escapeXml(
    String(hp ?? 1)
  )}</text>`
      : ""
  }
</svg>`;

  const baseCard = sharp(Buffer.from(svgFrame)).png();
  const portraitNamed =
    typeof cardDesc.art?.sprite?.named === "string"
      ? cardDesc.art.sprite.named
      : cardDesc.name;
  const portraitBytes = await resolvePortraitPngBuffer(portraitNamed);

  if (!portraitBytes) {
    return baseCard.toBuffer();
  }

  try {
    const resizedPortrait = await sharp(portraitBytes)
      .resize(392, 312, {
        fit: "contain",
        kernel: sharp.kernel.nearest,
        background: { r: 12, g: 15, b: 26, alpha: 1 },
      })
      .png()
      .toBuffer();

    return await baseCard
      .composite([{ input: resizedPortrait, left: 104, top: 84 }])
      .png()
      .toBuffer();
  } catch {
    return baseCard.toBuffer();
  }
}

export default async function wholeCardImageHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const cardId = String(
    (Array.isArray(req.query.cardId) ? req.query.cardId[0] : req.query.cardId) ||
      "minion_beetle_knight"
  );
  const projectId = Array.isArray(req.query.projectId)
    ? req.query.projectId[0]
    : req.query.projectId;

  const session = await getSessionDirect(req);
  const userSub = session?.token?.sub ?? "";
  const accessToken = (session?.token?.accessToken as string | undefined) ?? "";

  let cardDesc: AuthoringCardDesc | null = null;
  let revisionTag = "catalog";

  if (projectId) {
    const gqlClient = new AuthoringGraphQLDataClient(
      { userSub, accessToken },
      { allowAnonymous: true }
    );
    const preview = await gqlClient.getSharedCardPreview({
      projectId,
      cardKey: cardId,
    });
    if (!preview) {
      res.status(404).json({ error: "Shared card preview not found or private" });
      return;
    }
    cardDesc = preview.cardDesc;
    revisionTag = `${preview.projectId}-r${preview.revisionNumber}`;
  } else {
    try {
      const gqlRes = await fetch(`${graphqlHost.replace(/\/+$/, "")}/graphql`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: `query GetSharedCatalogCard($id: String!) {
            cardById(id: $id) {
              id
              cardScript
            }
          }`,
          variables: { id: cardId },
        }),
      });
      if (gqlRes.ok) {
        const parsed = (await gqlRes.json()) as {
          data?: { cardById?: { cardScript?: AuthoringCardDesc } | null };
        };
        if (parsed.data?.cardById?.cardScript) {
          cardDesc = parsed.data.cardById.cardScript;
        }
      }
    } catch {
      // Fallback below
    }

    if (!cardDesc) {
      cardDesc = {
        id: cardId,
        name: cardId
          .replace(/^(minion|spell|weapon|hero)_/i, "")
          .replace(/_/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase()),
        type: cardId.startsWith("spell_")
          ? "SPELL"
          : cardId.startsWith("weapon_")
          ? "WEAPON"
          : "MINION",
        heroClass: "ANY",
        rarity: "RARE",
        baseManaCost: 3,
        baseAttack: 3,
        baseHp: 4,
        description: "Guard. Opener: Gain 3 Armor.",
      };
    }
  }

  const etag = `"whole-card-${revisionTag}-${cardId}"`;
  if (req.headers["if-none-match"] === etag) {
    res.status(304).end();
    return;
  }

  const png = await renderWholeCardPng(cardDesc, cardId);
  res
    .status(200)
    .setHeader("Content-Type", "image/png")
    .setHeader("ETag", etag)
    .setHeader(
      "Cache-Control",
      projectId ? "public, max-age=0, must-revalidate" : "public, max-age=3600"
    )
    .send(png);
}
