import { displayCard } from "../../../lib/card-face/portrait";
import sharp from "sharp";
import type {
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

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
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
  const {renderCardImage, CARD_IMAGE_WIDTH, CARD_IMAGE_HEIGHT} = await import("../../card-image");
  const card = displayCard(entry.cardDesc, entry.artHash);
  const image = await renderCardImage({ ...card, id: card.id ?? cardKey }, options.embeddedArtBase64Png ?? undefined);
  const width = options.width ?? CARD_IMAGE_WIDTH;
  const height = options.height ?? CARD_IMAGE_HEIGHT;
  const resized = width === CARD_IMAGE_WIDTH && height === CARD_IMAGE_HEIGHT ? image :
    await sharp(image).resize(width, height, {fit: "contain", background: "transparent"}).png().toBuffer();
  return {base64Data: resized.toString("base64"), width, height, mimeType: "image/png"};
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
