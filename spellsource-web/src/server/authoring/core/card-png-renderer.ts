import { displayCard } from "../../../lib/card-face/portrait";
import { decodePngDataUrlOrBase64 } from "../../../lib/png-dimensions";
import sharp, { type OverlayOptions } from "sharp";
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
 * Returns an authorized Unity hand capture at the requested output size.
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
  const resized = await sharp(image).resize(width, height, {fit: "contain", kernel: "nearest", background: "transparent"}).png().toBuffer();
  return {base64Data: resized.toString("base64"), width, height, mimeType: "image/png"};
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 6) {
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0,
    ];
  }
  return [255, 243, 176];
}

/**
 * Renders a deterministic stepped 10 FPS pixel-art cel strip PNG (`320x200`) from the
 * authored `ParticleHierarchySpec.inlineTextures` sprite sheet using nearest-neighbor
 * pixel scaling (retiring fake illustrative SVG `<circle>` storyboard fallbacks per #2166).
 */
export async function renderVfxPreviewPng(
  _cardKey: string,
  spec: ParticleHierarchySpec,
  paletteHexes: string[] = ["#fff3b0", "#e09f3e", "#9e2a2b"]
): Promise<RenderedPngResult> {
  const width = 320;
  const height = 200;
  const colors = (paletteHexes.length > 0 ? paletteHexes : ["#fff3b0", "#e09f3e", "#9e2a2b"]).map(
    parseHexRgb
  );
  const outline: [number, number, number] = [0x21, 0x21, 0x5c];

  // Build crisp 4-panel pixel-grid checkerboard backdrop directly in raw RGBA (zero SVG circles!)
  const rgba = new Uint8Array(width * height * 4);
  const setPx = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const off = (y * width + x) * 4;
    rgba[off] = r;
    rgba[off + 1] = g;
    rgba[off + 2] = b;
    rgba[off + 3] = a;
  };
  const fillRect = (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    r: number,
    g: number,
    b: number
  ) => {
    for (let y = ry; y < ry + rh; y++) {
      for (let x = rx; x < rx + rw; x++) {
        setPx(x, y, r, g, b, 255);
      }
    }
  };

  // Outer slate-indigo frame
  fillRect(0, 0, width, height, 13, 16, 28);
  for (let x = 0; x < width; x++) {
    setPx(x, 0, 79, 93, 148);
    setPx(x, height - 1, 79, 93, 148);
  }
  for (let y = 0; y < height; y++) {
    setPx(0, y, 79, 93, 148);
    setPx(width - 1, y, 79, 93, 148);
  }

  const slotCount = 4;
  const slotW = 68;
  const slotH = 136;
  const slotY = 32;

  for (let s = 0; s < slotCount; s++) {
    const sx = 10 + s * 76;
    // 8px pixel-grid checkerboard cel well
    for (let py = 0; py < slotH; py++) {
      for (let px = 0; px < slotW; px++) {
        const checker = ((px >> 3) + (py >> 3)) & 1;
        const bg = checker ? [26, 30, 48] : [19, 23, 38];
        setPx(sx + px, slotY + py, bg[0], bg[1], bg[2]);
      }
    }
    // 1px crisp cel border
    for (let px = 0; px < slotW; px++) {
      setPx(sx + px, slotY, 54, 64, 107);
      setPx(sx + px, slotY + slotH - 1, 54, 64, 107);
    }
    for (let py = 0; py < slotH; py++) {
      setPx(sx, slotY + py, 54, 64, 107);
      setPx(sx + slotW - 1, slotY + py, 54, 64, 107);
    }
  }

  const texEntry = spec.inlineTextures?.[0];
  const texB64 = texEntry?.base64Png;
  let texBuf: Buffer | null = null;
  if (texB64) {
    try {
      texBuf = decodePngDataUrlOrBase64(texB64);
    } catch {
      texBuf = null;
    }
  }
  const validTex = Boolean(texBuf);

  const composites: OverlayOptions[] = [];

  if (validTex && texBuf) {
    try {
      const meta = await sharp(texBuf).metadata();
      const sheetW = meta.width ?? 16;
      const sheetH = meta.height ?? 16;
      const cols = Math.max(1, Math.min(sheetW, texEntry?.gridCols || 1));
      const rows = Math.max(1, Math.min(sheetH, texEntry?.gridRows || 1));
      const celW = Math.max(1, Math.floor(sheetW / cols));
      const celH = Math.max(1, Math.floor(sheetH / rows));
      const totalCels = cols * rows;
      // Integer nearest-neighbor scale fitting inside 56x56 cel preview box
      const scale = Math.max(1, Math.min(4, Math.floor(56 / Math.max(celW, celH))));
      const scaledW = Math.min(slotW - 4, celW * scale);
      const scaledH = Math.min(slotH - 4, celH * scale);

      for (let s = 0; s < slotCount; s++) {
        const frameIdx =
          totalCels <= 1
            ? 0
            : Math.min(totalCels - 1, Math.round((s / (slotCount - 1)) * (totalCels - 1)));
        const col = frameIdx % cols;
        const row = Math.floor(frameIdx / cols);
        const celBuffer = await sharp(texBuf)
          .extract({
            left: col * celW,
            top: row * celH,
            width: celW,
            height: celH,
          })
          .resize(scaledW, scaledH, { kernel: "nearest" })
          .png()
          .toBuffer();
        const sx = 10 + s * 76;
        composites.push({
          input: celBuffer,
          left: sx + Math.floor((slotW - scaledW) / 2),
          top: slotY + Math.floor((slotH - scaledH) / 2),
        });
      }
    } catch {
      // Fall back to quantized pixel-grid motes below if sheet metadata fails
    }
  }

  if (composites.length === 0) {
    // Pixel-locked integer square motes with 1px #21215c dark indigo outline (zero circles/vectors)
    for (let s = 0; s < slotCount; s++) {
      const sx = 10 + s * 76;
      const cx = sx + Math.floor(slotW / 2);
      const cy = slotY + Math.floor(slotH / 2);
      const [r, g, b] = colors[s % colors.length];
      const pixelSize = 4;
      const offsets = [
        [0, 0],
        [-pixelSize * (s + 1), 0],
        [pixelSize * (s + 1), 0],
        [0, -pixelSize * (s + 1)],
        [0, pixelSize * (s + 1)],
      ];
      for (const [ox, oy] of offsets) {
        fillRect(
          cx + ox - 1,
          cy + oy - 1,
          pixelSize + 2,
          pixelSize + 2,
          outline[0],
          outline[1],
          outline[2]
        );
        fillRect(cx + ox, cy + oy, pixelSize, pixelSize, r, g, b);
      }
    }
  }

  let pipeline = sharp(Buffer.from(rgba), {
    raw: { width, height, channels: 4 },
  });
  if (composites.length > 0) {
    pipeline = pipeline.composite(composites);
  }
  const pngBuffer = await pipeline.png().toBuffer();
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
