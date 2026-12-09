import sharp from "sharp";
import type {
  AuthoringCardDesc,
  AuthoringCardEntry,
  ParticleHierarchySpec,
  PlayableMatchEntity,
  PlayableMatchSnapshot,
} from "../../../lib/authoring-types";

export interface RenderedPngResult {
  base64Data: string;
  width: number;
  height: number;
  mimeType: "image/png";
}

interface ColorRamp {
  primary: string;
  secondary: string;
  highlight: string;
  shadow: string;
}

const HERO_CLASS_RAMPS: Record<string, ColorRamp> = {
  BLUE: { primary: "#2c5ea8", secondary: "#1a3566", highlight: "#7cc2ff", shadow: "#0d1b36" },
  RED: { primary: "#a82c2c", secondary: "#661818", highlight: "#ff8c7a", shadow: "#330b0b" },
  GREEN: { primary: "#2e7d47", secondary: "#1b4d2b", highlight: "#7ee09b", shadow: "#0d2615" },
  GOLD: { primary: "#c79426", secondary: "#7a5812", highlight: "#ffe27a", shadow: "#3b2907" },
  WHITE: { primary: "#b8c2d6", secondary: "#707a91", highlight: "#ffffff", shadow: "#2f3545" },
  BLACK: { primary: "#3d3a4d", secondary: "#211f2b", highlight: "#9892b8", shadow: "#100f17" },
  VIOLET: { primary: "#6e389c", secondary: "#401d5e", highlight: "#c88aff", shadow: "#1f0d30" },
  SILVER: { primary: "#5a7c96", secondary: "#334859", highlight: "#b5dcf7", shadow: "#19242e" },
  BROWN: { primary: "#7d542e", secondary: "#4d3219", highlight: "#d6a16d", shadow: "#26180b" },
  RUST: { primary: "#9c4727", secondary: "#5e2814", highlight: "#f09067", shadow: "#2e1208" },
  TEAL: { primary: "#227c85", secondary: "#13494f", highlight: "#73e3ed", shadow: "#092529" },
  AMBER: { primary: "#bd741c", secondary: "#73440d", highlight: "#ffc46b", shadow: "#382005" },
  CRIMSON: { primary: "#911d3c", secondary: "#570e22", highlight: "#f56e92", shadow: "#2b0610" },
  NAVY: { primary: "#22376e", secondary: "#121e40", highlight: "#6c8ce0", shadow: "#090f21" },
  ANY: { primary: "#5d6475", secondary: "#373c47", highlight: "#adb6cc", shadow: "#1b1e24" },
};

const RARITY_COLORS: Record<string, string> = {
  FREE: "#8d96a8",
  COMMON: "#e6ebf5",
  RARE: "#2e86ff",
  EPIC: "#a64dff",
  LEGENDARY: "#ff9d1c",
};

function rgbaToHex(c?: { r: number; g: number; b: number } | null): string | undefined {
  if (!c || typeof c.r !== "number" || typeof c.g !== "number" || typeof c.b !== "number") {
    return undefined;
  }
  const toByte = (v: number) => {
    const scaled = v <= 1 ? Math.round(v * 255) : Math.round(v);
    return Math.max(0, Math.min(255, scaled)).toString(16).padStart(2, "0");
  };
  return `#${toByte(c.r)}${toByte(c.g)}${toByte(c.b)}`;
}

export function resolveCardColorRamp(desc: AuthoringCardDesc): ColorRamp {
  const heroKey = (desc.heroClass || "ANY").toUpperCase();
  const base = HERO_CLASS_RAMPS[heroKey] ?? HERO_CLASS_RAMPS.ANY;
  return {
    primary: rgbaToHex(desc.art?.primary) ?? base.primary,
    secondary: rgbaToHex(desc.art?.secondary) ?? base.secondary,
    highlight: rgbaToHex(desc.art?.highlight) ?? base.highlight,
    shadow: rgbaToHex(desc.art?.shadow) ?? base.shadow,
  };
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wrapTextLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const cleaned = text.replace(/[$#]/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const words = cleaned.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxCharsPerLine || !current) {
      current = next;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  const consumedWords = lines.join(" ").split(" ").filter(Boolean).length;
  const remaining = words.slice(consumedWords).join(" ");
  if (remaining) {
    lines.push(
      remaining.length > maxCharsPerLine + 4
        ? `${remaining.slice(0, maxCharsPerLine + 1)}...`
        : remaining
    );
  } else if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

function buildProceduralEmblemSvg(cardKey: string, type: string, ramp: ColorRamp): string {
  let hash = 2166136261;
  for (let i = 0; i < cardKey.length; i++) {
    hash ^= cardKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const rects: string[] = [];
  const cell = 12;
  const originX = 112;
  const originY = 66;
  const palette = [ramp.highlight, ramp.primary, "#f7e9c6", ramp.secondary];
  for (let gy = 0; gy < 8; gy++) {
    for (let gx = 0; gx < 4; gx++) {
      const bit = ((hash >>> ((gy * 4 + gx) % 29)) ^ (gx + gy)) & 3;
      if (bit === 0) continue;
      const fill = palette[bit % palette.length];
      const xLeft = originX + gx * cell;
      const xRight = originX + (7 - gx) * cell;
      const y = originY + gy * cell;
      rects.push(`<rect x="${xLeft}" y="${y}" width="${cell}" height="${cell}" fill="${fill}"/>`);
      rects.push(`<rect x="${xRight}" y="${y}" width="${cell}" height="${cell}" fill="${fill}"/>`);
    }
  }
  const badgeShape =
    type === "SPELL"
      ? `<circle cx="160" cy="114" r="56" fill="none" stroke="${ramp.highlight}" stroke-width="3" stroke-dasharray="6 4"/>`
      : type === "WEAPON"
      ? `<polygon points="160,52 218,114 160,176 102,114" fill="none" stroke="${ramp.highlight}" stroke-width="3"/>`
      : `<rect x="102" y="58" width="116" height="112" rx="10" fill="none" stroke="${ramp.highlight}" stroke-width="2.5"/>`;
  return `${badgeShape}${rects.join("")}`;
}

export interface RenderCardPngOptions {
  width?: number;
  height?: number;
  embeddedArtBase64Png?: string | null;
}

/**
 * Rasterizes a crisp Spellsource card frame PNG via `sharp` SVG->PNG pipeline.
 */
export async function renderCardFramePng(
  cardKey: string,
  entry: AuthoringCardEntry,
  options: RenderCardPngOptions = {}
): Promise<RenderedPngResult> {
  const width = options.width ?? 320;
  const height = options.height ?? 448;
  const desc = entry.cardDesc ?? {};
  const type = (desc.type || "MINION").toUpperCase();
  const rarity = (desc.rarity || "COMMON").toUpperCase();
  const heroClass = (desc.heroClass || "ANY").toUpperCase();
  const title = (desc.name || cardKey).trim();
  const ramp = resolveCardColorRamp(desc);
  const rarityColor = RARITY_COLORS[rarity] ?? RARITY_COLORS.COMMON;

  const rawArt = options.embeddedArtBase64Png?.trim();
  const cleanArtBase64 =
    rawArt && rawArt.startsWith("data:") ? rawArt.slice(rawArt.indexOf(",") + 1) : rawArt;
  const isValidPngBase64 =
    Boolean(cleanArtBase64) && Buffer.from(cleanArtBase64!, "base64").subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const artContent = isValidPngBase64
    ? `<image x="44" y="42" width="232" height="148" preserveAspectRatio="xMidYMid slice" image-rendering="pixelated" href="data:image/png;base64,${cleanArtBase64}"/>`
    : buildProceduralEmblemSvg(cardKey, type, ramp);

  const showMana = type !== "CLASS" && type !== "FORMAT" && type !== "ENCHANTMENT";
  const manaCost = typeof desc.baseManaCost === "number" ? desc.baseManaCost : 0;

  const attackVal =
    type === "MINION"
      ? desc.baseAttack
      : type === "WEAPON"
      ? desc.damage ?? desc.baseAttack
      : undefined;
  const hpVal =
    type === "MINION" || type === "HERO"
      ? desc.baseHp ?? (typeof desc.attributes?.MAX_HP === "number" ? (desc.attributes.MAX_HP as number) : undefined)
      : type === "WEAPON"
      ? desc.durability ?? desc.baseHp
      : undefined;

  const titleFontSize = title.length > 22 ? 16 : title.length > 16 ? 19 : 22;
  const descLines = wrapTextLines(desc.description ?? "", 28, 5);
  const footerLabel = (desc.race || `${heroClass} ${type}`).toUpperCase();

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 320 448">
  <defs>
    <linearGradient id="frameGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${ramp.primary}"/>
      <stop offset="60%" stop-color="${ramp.secondary}"/>
      <stop offset="100%" stop-color="${ramp.shadow}"/>
    </linearGradient>
    <linearGradient id="artBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${ramp.shadow}"/>
      <stop offset="100%" stop-color="${ramp.secondary}"/>
    </linearGradient>
  </defs>

  <!-- Outer Card Shell -->
  <rect x="4" y="4" width="312" height="440" rx="20" fill="url(#frameGrad)" stroke="${ramp.highlight}" stroke-width="4"/>
  <rect x="14" y="14" width="292" height="420" rx="14" fill="none" stroke="#121521" stroke-width="2" opacity="0.7"/>

  <!-- Art Portrait Window -->
  <rect x="40" y="38" width="240" height="156" rx="12" fill="url(#artBg)" stroke="${ramp.highlight}" stroke-width="3"/>
  ${artContent}

  <!-- Rarity Emblem -->
  <polygon points="160,183 173,195 160,207 147,195" fill="${rarityColor}" stroke="#121521" stroke-width="2.5"/>

  <!-- High-Contrast Title Banner -->
  <rect x="24" y="206" width="272" height="42" rx="10" fill="#fdf7e7" stroke="#2c2416" stroke-width="3"/>
  <text x="160" y="234" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="${titleFontSize}" font-weight="800" fill="#101424">${escapeXml(title)}</text>

  <!-- Rules Scroll Box -->
  <rect x="30" y="258" width="260" height="132" rx="10" fill="#f5ecd7" stroke="#3a3020" stroke-width="2.5"/>
  ${descLines
    .map(
      (line, idx) =>
        `<text x="160" y="${286 + idx * 22}" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="15" font-weight="600" fill="#1b1f2e">${escapeXml(line)}</text>`
    )
    .join("\n  ")}

  <!-- Footer Type / Tribe Plaque -->
  <rect x="78" y="400" width="164" height="28" rx="8" fill="#181c2b" stroke="${ramp.highlight}" stroke-width="2"/>
  <text x="160" y="419" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="12" font-weight="700" fill="#f0f4ff">${escapeXml(footerLabel)}</text>

  ${
    showMana
      ? `<!-- Mana Crystal Gem -->
  <polygon points="36,10 62,24 62,52 36,66 10,52 10,24" fill="#1e78ff" stroke="#d9eeff" stroke-width="3"/>
  <text x="36" y="47" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="26" font-weight="900" fill="#ffffff">${manaCost}</text>`
      : ""
  }

  ${
    typeof attackVal === "number"
      ? `<!-- Attack Badge -->
  <circle cx="36" cy="408" r="26" fill="#e09a22" stroke="#fff2cc" stroke-width="3"/>
  <text x="36" y="417" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="25" font-weight="900" fill="#11131c">${attackVal}</text>`
      : ""
  }

  ${
    typeof hpVal === "number"
      ? `<!-- Health / Durability Badge -->
  <circle cx="284" cy="408" r="26" fill="#c92a35" stroke="#ffd9dc" stroke-width="3"/>
  <text x="284" y="417" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="25" font-weight="900" fill="#ffffff">${hpVal}</text>`
      : ""
  }
</svg>`;

  const pngBuffer = await sharp(Buffer.from(svg, "utf8")).png().toBuffer();
  return {
    base64Data: pngBuffer.toString("base64"),
    width,
    height,
    mimeType: "image/png",
  };
}

/**
 * Renders a deterministic stepped 10 FPS VFX preview strip PNG (`320x200`) for a `ParticleHierarchySpec`.
 */
export async function renderVfxPreviewPng(
  cardKey: string,
  spec: ParticleHierarchySpec,
  paletteHexes: string[] = ["#fff3b0", "#e09f3e", "#9e2a2b"]
): Promise<RenderedPngResult> {
  const width = 320;
  const height = 200;
  const colors = paletteHexes.length > 0 ? paletteHexes : ["#fff3b0", "#e09f3e", "#9e2a2b"];
  const tex = spec.inlineTextures?.[0]?.base64Png;
  const validTex =
    Boolean(tex) &&
    Buffer.from(tex!, "base64").subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const timestamps = [0.0, 0.25, 0.5, 0.8];
  const framesSvg = timestamps
    .map((t, idx) => {
      const x = 10 + idx * 76;
      const radius = 10 + idx * 6;
      const c1 = colors[idx % colors.length];
      const c2 = colors[(idx + 1) % colors.length];
      return `<g>
        <rect x="${x}" y="46" width="68" height="112" rx="8" fill="#141829" stroke="#36406b" stroke-width="2"/>
        <circle cx="${x + 34}" cy="102" r="${radius}" fill="${c2}" opacity="0.45"/>
        <circle cx="${x + 34}" cy="102" r="${Math.max(5, radius - 7)}" fill="${c1}" opacity="0.9"/>
        ${
          validTex
            ? `<image x="${x + 18}" y="86" width="32" height="32" image-rendering="pixelated" href="data:image/png;base64,${tex}"/>`
            : `<rect x="${x + 28}" y="96" width="12" height="12" fill="#ffffff"/>`
        }
        <text x="${x + 34}" y="176" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" font-weight="700" fill="#b9c4e6">t=${t.toFixed(2)}s</text>
      </g>`;
    })
    .join("\n");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect x="0" y="0" width="${width}" height="${height}" rx="12" fill="#0d101c" stroke="#4f5d94" stroke-width="3"/>
    <text x="160" y="28" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800" fill="#f4f6ff">${escapeXml(`10 FPS VFX: ${cardKey} (${spec.effectCategory})`)}</text>
    ${framesSvg}
  </svg>`;

  const pngBuffer = await sharp(Buffer.from(svg, "utf8")).png().toBuffer();
  return {
    base64Data: pngBuffer.toString("base64"),
    width,
    height,
    mimeType: "image/png",
  };
}

/**
 * Renders a crisp battlefield diagram PNG (`480x280`) summarizing both players, resources, and board minions.
 */
export async function renderBoardDiagramPng(
  snapshot: Partial<PlayableMatchSnapshot> & { label?: string }
): Promise<RenderedPngResult> {
  const width = 480;
  const height = 280;
  const entities: PlayableMatchEntity[] = snapshot.gameState?.entities ?? [];
  const p0Board = entities.filter(
    (e) => e.owner === 0 && (e.location?.zone === "BATTLEFIELD" || e.entityType === "MINION")
  );
  const p1Board = entities.filter(
    (e) => e.owner === 1 && (e.location?.zone === "BATTLEFIELD" || e.entityType === "MINION")
  );
  const p0Hero = entities.find((e) => e.owner === 0 && e.cardType === "HERO");
  const p1Hero = entities.find((e) => e.owner === 1 && e.cardType === "HERO");

  const renderMinionRow = (minions: PlayableMatchEntity[], y: number, fill: string) =>
    minions
      .slice(0, 7)
      .map((m, i) => {
        const x = 24 + i * 62;
        return `<g>
          <rect x="${x}" y="${y}" width="56" height="64" rx="8" fill="${fill}" stroke="#e2e8ff" stroke-width="2"/>
          <text x="${x + 28}" y="${y + 24}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="9" font-weight="700" fill="#ffffff">${escapeXml((m.name || m.cardId).slice(0, 8))}</text>
          <text x="${x + 28}" y="${y + 50}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="900" fill="#ffe27a">${m.attack ?? 0}/${m.hp ?? 1}</text>
        </g>`;
      })
      .join("\n");

  const header = snapshot.label || `Turn ${snapshot.turnNumber ?? 1} (Active P${snapshot.activePlayerId ?? 0})`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect x="0" y="0" width="${width}" height="${height}" rx="12" fill="#14192b" stroke="#47558a" stroke-width="3"/>
    <text x="240" y="24" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="800" fill="#ffffff">${escapeXml(header)}</text>
    <text x="24" y="48" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" fill="#ff9ca6">${escapeXml(`Opponent: ${p1Hero?.name ?? "Enemy Hero"} (HP ${p1Hero?.hp ?? 30})`)}</text>
    ${renderMinionRow(p1Board, 58, "#59222c")}
    <line x1="20" y1="142" x2="460" y2="142" stroke="#394470" stroke-width="2" stroke-dasharray="6 4"/>
    ${renderMinionRow(p0Board, 156, "#21467a")}
    <text x="24" y="256" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="700" fill="#8ce0ff">${escapeXml(`Player 0: ${p0Hero?.name ?? "Friendly Hero"} (HP ${p0Hero?.hp ?? 30} | Mana ${p0Hero?.mana ?? 1}/${p0Hero?.maxMana ?? 1})`)}</text>
  </svg>`;

  const pngBuffer = await sharp(Buffer.from(svg, "utf8")).png().toBuffer();
  return {
    base64Data: pngBuffer.toString("base64"),
    width,
    height,
    mimeType: "image/png",
  };
}

/**
 * Generates a deterministic crisp symmetric pixel-art sprite PNG (`64x64` or custom size).
 */
export async function renderProceduralSpritePng(
  seed: number,
  paletteHexes: string[] = ["#1a1c2c", "#5d275d", "#b13e53", "#ef7d57", "#ffcd75", "#38b764"],
  size = 64
): Promise<RenderedPngResult> {
  const grid = 8;
  const cell = Math.max(1, Math.floor(size / grid));
  const rects: string[] = [];
  let s = (seed >>> 0) || 1337;
  for (let y = 1; y < grid - 1; y++) {
    for (let x = 1; x < grid / 2; x++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      if ((s & 3) === 0) continue;
      const color = paletteHexes[(s >>> 2) % paletteHexes.length];
      rects.push(`<rect x="${x * cell}" y="${y * cell}" width="${cell}" height="${cell}" fill="${color}"/>`);
      rects.push(`<rect x="${(grid - 1 - x) * cell}" y="${y * cell}" width="${cell}" height="${cell}" fill="${color}"/>`);
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <rect x="0" y="0" width="${size}" height="${size}" fill="${paletteHexes[0] ?? "#1a1c2c"}"/>
    ${rects.join("")}
  </svg>`;
  const pngBuffer = await sharp(Buffer.from(svg, "utf8")).png().toBuffer();
  return {
    base64Data: pngBuffer.toString("base64"),
    width: size,
    height: size,
    mimeType: "image/png",
  };
}
