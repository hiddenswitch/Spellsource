import { createHash } from "node:crypto";
import sharp, { type WebpOptions } from "sharp";
import { uploadedFile, uploadUrl } from "../../lib/authoring-uploads";
import { humanizeArtifactTitle } from "../../lib/authoring-artifact-title";
import {
  type AsepriteDocument,
  compositeFrameToRgba,
  readAsepriteDocument,
} from "../../lib/aseprite-codec";
import { storePrivateArt } from "./art-proposals";
import { userUploadStore } from "./user-files";

export interface OrderedPixelEdit {
  x: number;
  y: number;
}

export interface BespritedStrokeDiffVisuals {
  diffUrl: string;
  beforeUrl: string;
  afterUrl: string;
  width: number;
  height: number;
  zoom: number;
  changedPixelCount: number;
}

export interface BespritedArtifactVersionEntry {
  versionId: string;
  artifactSlug: string;
  title: string;
  summary: string;
  sha256: string;
  asepriteUploadName: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  frameCount: number;
  createdAt: string;
}

const CHECKER_DARK: [number, number, number] = [28, 30, 36];
const CHECKER_LIGHT: [number, number, number] = [40, 43, 52];

export { humanizeArtifactTitle };

function sanitizeHistorySlug(raw: string): string {
  return (
    raw
      .trim()
      .replace(/^\/workspace\/artifacts\//i, "")
      .replace(/\.(aseprite|ase)$/i, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .slice(0, 80) || "sprite"
  );
}

/**
 * Scales a cropped `1x` RGBA region `[cropX..cropX+cropW, cropY..cropY+cropH]`
 * by integer `zoom` using hard nearest-neighbor pixel blocks over a subtle dark checkerboard
 * so transparent pixels and 1px outlines read cleanly without text or chrome clutter.
 */
function renderZoomedNearestNeighborRgba(
  rgba1x: Uint8Array,
  srcW: number,
  cropX: number,
  cropY: number,
  cropW: number,
  cropH: number,
  zoom: number,
  cursorPixels?: ReadonlySet<number>
): Buffer {
  const outW = cropW * zoom;
  const outH = cropH * zoom;
  const out = Buffer.allocUnsafe(outW * outH * 4);
  const halfZoom = Math.max(1, Math.floor(zoom / 2));

  for (let cy = 0; cy < cropH; cy++) {
    const sy = cropY + cy;
    for (let cx = 0; cx < cropW; cx++) {
      const sx = cropX + cx;
      const sOff = (sy * srcW + sx) * 4;
      const sr = rgba1x[sOff] ?? 0;
      const sg = rgba1x[sOff + 1] ?? 0;
      const sb = rgba1x[sOff + 2] ?? 0;
      const sa = rgba1x[sOff + 3] ?? 0;
      const isCursor = cursorPixels?.has(sy * srcW + sx) ?? false;

      for (let py = 0; py < zoom; py++) {
        const dy = cy * zoom + py;
        const checkerY = Math.floor(py / halfZoom) + cy * 2;
        for (let px = 0; px < zoom; px++) {
          const dx = cx * zoom + px;
          const checkerX = Math.floor(px / halfZoom) + cx * 2;
          const bg = (checkerX + checkerY) % 2 === 0 ? CHECKER_DARK : CHECKER_LIGHT;

          let r: number;
          let g: number;
          let b: number;
          if (sa === 255) {
            r = sr;
            g = sg;
            b = sb;
          } else if (sa === 0) {
            r = bg[0];
            g = bg[1];
            b = bg[2];
          } else {
            const a = sa / 255;
            r = Math.round(sr * a + bg[0] * (1 - a));
            g = Math.round(sg * a + bg[1] * (1 - a));
            b = Math.round(sb * a + bg[2] * (1 - a));
          }

          // Subtle 1-screen-pixel crisp white outline around the active stroke block during animation
          if (
            isCursor &&
            (px === 0 || py === 0 || px === zoom - 1 || py === zoom - 1)
          ) {
            r = Math.min(255, Math.round(r * 0.35 + 255 * 0.65));
            g = Math.min(255, Math.round(g * 0.35 + 245 * 0.65));
            b = Math.min(255, Math.round(b * 0.35 + 190 * 0.65));
          }

          const dOff = (dy * outW + dx) * 4;
          out[dOff] = r;
          out[dOff + 1] = g;
          out[dOff + 2] = b;
          out[dOff + 3] = 255;
        }
      }
    }
  }
  return out;
}

/**
 * Computes `afterRgba` in-memory for `besprited_preview_patch` arguments without
 * mutating the sandbox document so preview patches also render an animated WebP stroke diff.
 */
export function simulatePreviewPatchCompositeRgba(
  doc: AsepriteDocument,
  opArguments: Record<string, unknown>
): { beforeRgba: Uint8Array; afterRgba: Uint8Array; orderedPixels: OrderedPixelEdit[] } {
  const frameIdx =
    typeof opArguments.frame === "number"
      ? Math.max(0, Math.min(doc.frames.length - 1, Math.trunc(opArguments.frame)))
      : 0;
  const beforeRgba = new Uint8Array(compositeFrameToRgba(doc, frameIdx));
  const cloned: AsepriteDocument = {
    ...doc,
    frames: doc.frames.map((fr, idx) =>
      idx !== frameIdx
        ? fr
        : {
            ...fr,
            cels: fr.cels.map((cel) => ({
              ...cel,
              rgba: new Uint8Array(cel.rgba),
            })),
          }
    ),
  };

  const resolveLayerIdx = (layerRef: unknown): number => {
    if (typeof layerRef === "number" && layerRef >= 0 && layerRef < cloned.layers.length) {
      return Math.trunc(layerRef);
    }
    if (typeof layerRef === "string" && layerRef.trim()) {
      const target = layerRef.trim().split("/").at(-1)?.toLowerCase() ?? "";
      const found = cloned.layers.findIndex((l) => l.name.toLowerCase() === target);
      if (found >= 0) return found;
    }
    const nonGroup = cloned.layers.findIndex((l) => !l.isGroup && l.visible);
    return nonGroup >= 0 ? nonGroup : 0;
  };

  const parseRgbaTuple = (raw: unknown): [number, number, number, number] | undefined =>
    Array.isArray(raw) && raw.length >= 4
      ? [Number(raw[0]) & 255, Number(raw[1]) & 255, Number(raw[2]) & 255, Number(raw[3]) & 255]
      : undefined;

  const orderedPixels: OrderedPixelEdit[] = [];
  const applyBatch = (
    layerRef: unknown,
    rawPixels: unknown,
    batchPaletteIdx?: unknown,
    batchRgbaRaw?: unknown
  ) => {
    if (!Array.isArray(rawPixels)) return;
    const layerIndex = resolveLayerIdx(layerRef);
    const frame = cloned.frames[frameIdx];
    if (!frame) return;
    let cel = frame.cels.find((c) => c.layerIndex === layerIndex);
    if (!cel) {
      cel = {
        layerIndex,
        x: 0,
        y: 0,
        width: cloned.width,
        height: cloned.height,
        opacity: 255,
        rgba: new Uint8Array(cloned.width * cloned.height * 4),
      };
      frame.cels.push(cel);
    }
    const batchRgba = parseRgbaTuple(batchRgbaRaw);
    for (const item of rawPixels) {
      let x = -1;
      let y = -1;
      let rgba: [number, number, number, number] | undefined;
      if (Array.isArray(item) && item.length >= 2) {
        x = Math.trunc(Number(item[0]));
        y = Math.trunc(Number(item[1]));
        if (item.length >= 6) {
          rgba = [
            Number(item[2]) & 255,
            Number(item[3]) & 255,
            Number(item[4]) & 255,
            Number(item[5]) & 255,
          ];
        } else if (batchRgba) {
          rgba = batchRgba;
        } else if (typeof batchPaletteIdx === "number") {
          const sw = cloned.palette[Math.trunc(batchPaletteIdx)];
          rgba = sw ? [sw.r, sw.g, sw.b, sw.a] : [0, 0, 0, 0];
        }
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        x = Math.trunc(Number(rec.x));
        y = Math.trunc(Number(rec.y));
        const pxRgba = parseRgbaTuple(rec.rgba) ?? batchRgba;
        if (pxRgba) {
          rgba = pxRgba;
        } else if (typeof (rec.paletteIndex ?? batchPaletteIdx) === "number") {
          const pIdx = Math.trunc(Number(rec.paletteIndex ?? batchPaletteIdx));
          const sw = cloned.palette[pIdx];
          rgba =
            pIdx === cloned.transparentPaletteIndex
              ? [0, 0, 0, 0]
              : sw
              ? [sw.r, sw.g, sw.b, sw.a]
              : [0, 0, 0, 0];
        }
      }
      if (
        rgba &&
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        x >= cel.x &&
        y >= cel.y &&
        x < cel.x + cel.width &&
        y < cel.y + cel.height
      ) {
        const off = ((y - cel.y) * cel.width + (x - cel.x)) * 4;
        cel.rgba[off] = rgba[0];
        cel.rgba[off + 1] = rgba[1];
        cel.rgba[off + 2] = rgba[2];
        cel.rgba[off + 3] = rgba[3];
        orderedPixels.push({ x, y });
      }
    }
  };

  const batchList = Array.isArray(opArguments.batches)
    ? opArguments.batches
    : Array.isArray(opArguments.edits)
    ? opArguments.edits
    : null;
  if (batchList) {
    for (const b of batchList) {
      if (b && typeof b === "object") {
        const rec = b as Record<string, unknown>;
        applyBatch(
          rec.layerPath ?? rec.layer ?? opArguments.layerPath ?? opArguments.layer,
          rec.pixels,
          rec.paletteIndex ?? opArguments.paletteIndex,
          rec.rgba ?? opArguments.rgba
        );
      }
    }
  } else if (Array.isArray(opArguments.pixels)) {
    applyBatch(
      opArguments.layerPath ?? opArguments.layer,
      opArguments.pixels,
      opArguments.paletteIndex,
      opArguments.rgba
    );
  }

  const afterRgba = new Uint8Array(compositeFrameToRgba(cloned, frameIdx));
  return { beforeRgba, afterRgba, orderedPixels };
}

export async function buildZoomedMagentaDiffPng(params: {
  beforeRgba: Uint8Array;
  afterRgba: Uint8Array;
  width: number;
  height: number;
  zoom?: number;
}): Promise<{ pngBytes: Buffer; width: number; height: number; zoom: number; changedPixels: number }> {
  const { beforeRgba, afterRgba, width, height } = params;
  const diff1x = new Uint8Array(width * height * 4);
  let changedPixels = 0;
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const same =
      beforeRgba[o] === afterRgba[o] &&
      beforeRgba[o + 1] === afterRgba[o + 1] &&
      beforeRgba[o + 2] === afterRgba[o + 2] &&
      beforeRgba[o + 3] === afterRgba[o + 3];
    if (!same) {
      changedPixels++;
      diff1x[o] = 255;
      diff1x[o + 1] = 0;
      diff1x[o + 2] = 210;
      diff1x[o + 3] = 255;
    } else if ((afterRgba[o + 3] ?? 0) > 0) {
      diff1x[o] = Math.round(afterRgba[o] * 0.42);
      diff1x[o + 1] = Math.round(afterRgba[o + 1] * 0.42);
      diff1x[o + 2] = Math.round(afterRgba[o + 2] * 0.42);
      diff1x[o + 3] = afterRgba[o + 3];
    }
  }
  const built = await buildZoomedSpritePng({
    rgba1x: diff1x,
    width,
    height,
    zoom: params.zoom ?? 8,
  });
  return { ...built, changedPixels };
}

export async function buildZoomedSpritePng(params: {
  rgba1x: Uint8Array;
  width: number;
  height: number;
  zoom?: number;
}): Promise<{ pngBytes: Buffer; width: number; height: number; zoom: number }> {
  const { rgba1x, width, height } = params;
  const requestedZoom = Math.max(1, Math.min(12, Math.trunc(params.zoom ?? 8)));
  const maxSide = Math.max(1, width, height);
  const zoom =
    maxSide * requestedZoom > 1024
      ? Math.max(1, Math.floor(1024 / maxSide))
      : requestedZoom;
  const outW = width * zoom;
  const outH = height * zoom;
  const zoomed = renderZoomedNearestNeighborRgba(
    rgba1x,
    width,
    0,
    0,
    width,
    height,
    zoom
  );
  const pngBytes = await sharp(zoomed, {
    raw: { width: outW, height: outH, channels: 4 },
  })
    .png()
    .toBuffer();
  return { pngBytes, width: outW, height: outH, zoom };
}

/**
 * Generates:
 * - `diffUrl`: Looping lossless animated WebP (`image/webp`) replaying the drawing strokes
 *   step-by-step slowly enough to follow clearly (`650ms` start -> `240ms` per stroke step -> `1150ms` final hold).
 * - `beforeUrl`: Crisp `8x` nearest-neighbor still PNG before the strokes.
 * - `afterUrl`: Crisp `8x` nearest-neighbor still PNG after the strokes.
 */
export async function buildStrokeDiffVisuals(params: {
  ctx: { userSub: string; accessToken?: string };
  beforeRgba: Uint8Array;
  afterRgba: Uint8Array;
  width: number;
  height: number;
  orderedPixels?: OrderedPixelEdit[];
  zoom?: number;
}): Promise<BespritedStrokeDiffVisuals> {
  const { ctx, beforeRgba, afterRgba, width, height } = params;
  const changedIndices: number[] = [];
  const seen = new Set<number>();

  const pushIfChanged = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const idx = y * width + x;
    if (seen.has(idx)) return;
    const off = idx * 4;
    if (
      beforeRgba[off] !== afterRgba[off] ||
      beforeRgba[off + 1] !== afterRgba[off + 1] ||
      beforeRgba[off + 2] !== afterRgba[off + 2] ||
      beforeRgba[off + 3] !== afterRgba[off + 3]
    ) {
      seen.add(idx);
      changedIndices.push(idx);
    }
  };

  for (const pt of params.orderedPixels ?? []) {
    pushIfChanged(pt.x, pt.y);
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pushIfChanged(x, y);
    }
  }

  // Keep the full unchunked canvas for all Spellsource sprites (<= 128x128 -> <= 1024x1024 at 8x);
  // only crop around changed bounds if an oversized canvas exceeds 128px on an axis.
  let cropX = 0;
  let cropY = 0;
  let cropW = width;
  let cropH = height;
  if ((width > 128 || height > 128) && changedIndices.length > 0) {
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    for (const idx of changedIndices) {
      const px = idx % width;
      const py = Math.floor(idx / width);
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const pad = 12;
    cropX = Math.max(0, minX - pad);
    cropY = Math.max(0, minY - pad);
    cropW = Math.min(width - cropX, maxX - minX + 1 + pad * 2);
    cropH = Math.min(height - cropY, maxY - minY + 1 + pad * 2);
  }

  const requestedZoom = Math.max(1, Math.min(12, Math.trunc(params.zoom ?? 8)));
  const maxSide = Math.max(1, cropW, cropH);
  const zoom =
    maxSide * requestedZoom > 1024
      ? Math.max(1, Math.floor(1024 / maxSide))
      : requestedZoom;
  const outW = cropW * zoom;
  const outH = cropH * zoom;

  const beforeZoomed = renderZoomedNearestNeighborRgba(
    beforeRgba,
    width,
    cropX,
    cropY,
    cropW,
    cropH,
    zoom
  );
  const afterZoomed = renderZoomedNearestNeighborRgba(
    afterRgba,
    width,
    cropX,
    cropY,
    cropW,
    cropH,
    zoom
  );

  const stepCount =
    changedIndices.length === 0 ? 1 : Math.min(12, Math.max(1, changedIndices.length));
  const chunkSize = Math.max(1, Math.ceil(changedIndices.length / stepCount));

  const frameBuffers: Buffer[] = [beforeZoomed];
  const delays: number[] = [650];

  if (changedIndices.length > 0) {
    const working = new Uint8Array(beforeRgba);
    for (let s = 0; s < stepCount; s++) {
      const slice = changedIndices.slice(s * chunkSize, (s + 1) * chunkSize);
      if (!slice.length) continue;
      const cursorSet = new Set<number>(slice);
      for (const idx of slice) {
        const off = idx * 4;
        working[off] = afterRgba[off];
        working[off + 1] = afterRgba[off + 1];
        working[off + 2] = afterRgba[off + 2];
        working[off + 3] = afterRgba[off + 3];
      }
      frameBuffers.push(
        renderZoomedNearestNeighborRgba(
          working,
          width,
          cropX,
          cropY,
          cropW,
          cropH,
          zoom,
          cursorSet
        )
      );
      delays.push(240);
    }
  }

  // Final clean hold frame (no cursor highlight)
  frameBuffers.push(afterZoomed);
  delays.push(1150);

  const totalFrames = frameBuffers.length;
  const stacked = Buffer.concat(frameBuffers);

  const animatedWebpOpts = {
    lossless: true,
    loop: 0,
    pageHeight: outH,
    delay: delays,
  } as WebpOptions;

  const [beforePng, afterPng, diffWebp] = await Promise.all([
    sharp(beforeZoomed, { raw: { width: outW, height: outH, channels: 4 } }).png().toBuffer(),
    sharp(afterZoomed, { raw: { width: outW, height: outH, channels: 4 } }).png().toBuffer(),
    sharp(stacked, {
      raw: { width: outW, height: outH * totalFrames, channels: 4 },
    })
      .webp(animatedWebpOpts)
      .toBuffer(),
  ]);

  const [beforeSaved, afterSaved, diffSaved] = await Promise.all([
    storePrivateArt(ctx, beforePng, "besprited-before.png"),
    storePrivateArt(ctx, afterPng, "besprited-after.png"),
    storePrivateArt(ctx, diffWebp, "besprited-diff.webp"),
  ]);

  return {
    diffUrl: diffSaved.artUrl,
    beforeUrl: beforeSaved.artUrl,
    afterUrl: afterSaved.artUrl,
    width: outW,
    height: outH,
    zoom,
    changedPixelCount: changedIndices.length,
  };
}

function historyIndexKey(projectId: string, slug: string): string {
  const safeProject = projectId.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 48) || "proj";
  return `besprited-history-${safeProject}-${slug}.json`;
}

export async function listBespritedArtifactVersions(params: {
  userSub: string;
  accessToken?: string;
  projectId: string;
  artifactNameOrPath: string;
}): Promise<BespritedArtifactVersionEntry[]> {
  const slug = sanitizeHistorySlug(params.artifactNameOrPath);
  const store = userUploadStore(params.userSub, params.accessToken ?? "");
  try {
    const file = await store.getArtifact(historyIndexKey(params.projectId, slug));
    if (!file) return [];
    const parsed = JSON.parse(file.bytes.toString("utf8"));
    return Array.isArray(parsed) ? (parsed as BespritedArtifactVersionEntry[]) : [];
  } catch {
    return [];
  } finally {
    store.close();
  }
}

export async function readBespritedArtifactVersionBytes(params: {
  userSub: string;
  accessToken?: string;
  asepriteUploadName: string;
}): Promise<Buffer | null> {
  const store = userUploadStore(params.userSub, params.accessToken ?? "");
  try {
    const file = await store.getArtifact(params.asepriteUploadName);
    return file ? Buffer.from(file.bytes) : null;
  } catch {
    return null;
  } finally {
    store.close();
  }
}

export async function recordBespritedArtifactVersion(params: {
  userSub: string;
  accessToken?: string;
  projectId: string;
  artifactNameOrPath: string;
  title?: string;
  summary: string;
  asepriteBytes: Buffer;
}): Promise<BespritedArtifactVersionEntry | null> {
  const slug = sanitizeHistorySlug(params.artifactNameOrPath);
  const sha256 = createHash("sha256").update(params.asepriteBytes).digest("hex");
  const existing = await listBespritedArtifactVersions({
    userSub: params.userSub,
    accessToken: params.accessToken,
    projectId: params.projectId,
    artifactNameOrPath: slug,
  });
  if (existing[0]?.sha256 === sha256) {
    return existing[0];
  }

  const doc = readAsepriteDocument(params.asepriteBytes);
  const frame0 = Buffer.from(compositeFrameToRgba(doc, 0));
  const pngBytes = await sharp(frame0, {
    raw: { width: doc.width, height: doc.height, channels: 4 },
  })
    .png()
    .toBuffer();

  const store = userUploadStore(params.userSub, params.accessToken ?? "");
  try {
    const [savedAse, savedThumb] = await Promise.all([
      store.putArtifact(`${slug}.aseprite`, params.asepriteBytes, "application/octet-stream"),
      storePrivateArt(
        { userSub: params.userSub, accessToken: params.accessToken },
        pngBytes,
        `${slug}-thumb.png`
      ),
    ]);
    const entry: BespritedArtifactVersionEntry = {
      versionId: `ase_${Date.now()}_${sha256.slice(0, 10)}`,
      artifactSlug: slug,
      title: params.title?.trim() || humanizeArtifactTitle(slug),
      summary: params.summary,
      sha256,
      asepriteUploadName: savedAse.name,
      thumbnailUrl:
        savedThumb.artUrl ||
        (uploadedFile(savedThumb.artUrl)
          ? savedThumb.artUrl
          : uploadUrl(params.userSub, savedAse.name)),
      width: doc.width,
      height: doc.height,
      frameCount: doc.frames.length,
      createdAt: new Date().toISOString(),
    };
    const next = [entry, ...existing].slice(0, 30);
    await store.putNamedArtifact(
      historyIndexKey(params.projectId, slug),
      Buffer.from(JSON.stringify(next), "utf8"),
      "application/json"
    );
    return entry;
  } catch {
    return null;
  } finally {
    store.close();
  }
}
