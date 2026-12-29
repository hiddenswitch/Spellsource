import { celDurationMs } from "./vfx-time";
import { unzlibSync, zlibSync } from "fflate";
import type { InlineSpriteSheetSpec } from "./authoring-types";

function getUtf8Decoder(): { decode(bytes: Uint8Array): string } {
  if (typeof TextDecoder !== "undefined") {
    const dec = new TextDecoder("utf-8");
    return { decode: (bytes: Uint8Array) => dec.decode(bytes) };
  }
  return {
    decode: (bytes: Uint8Array) =>
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"),
  };
}

function getUtf8Encoder(): { encode(str: string): Uint8Array } {
  if (typeof TextEncoder !== "undefined") {
    const enc = new TextEncoder();
    return { encode: (str: string) => enc.encode(str) };
  }
  return {
    encode: (str: string) => new Uint8Array(Buffer.from(str, "utf8")),
  };
}

export type AseColorDepth = 32 | 16 | 8;

export type AseLoopDirection = "Forward" | "Reverse" | "PingPong" | "PingPongReverse";

export interface AsePaletteColor {
  r: number;
  g: number;
  b: number;
  a: number;
  name?: string;
}

export interface AseLayerSpec {
  name: string;
  visible: boolean;
  editable?: boolean;
  isGroup: boolean;
  /** Raw Aseprite 0x2004 layerType (`0` = normal image layer, `1` = group layer). */
  layerType?: 0 | 1;
  /** Raw Aseprite 0x2004 16-bit flags bitmask (preserving collapsed/reference/lock flags losslessly). */
  flags?: number;
  childLevel: number;
  blendMode: number;
  opacity: number;
}

export interface AseCelSpec {
  layerIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  linkedFrame?: number;
  /**
   * Always normalized to 32bpp RGBA (`width * height * 4` bytes, top-to-bottom)
   * in memory; quantized automatically when encoding an `8bpp` Indexed document.
   */
  rgba: Uint8Array;
}

export interface AseFrameSpec {
  durationMs: number;
  cels: AseCelSpec[];
}

export interface AseTagSpec {
  name: string;
  from: number;
  to: number;
  loopDirection: AseLoopDirection;
  color?: [number, number, number];
}

export interface AseSliceKeySpec {
  frameNumber: number;
  x: number;
  y: number;
  width: number;
  height: number;
  center?: { x: number; y: number; width: number; height: number };
  /** Top-left pixel pivot inside the slice (converted to Unity 50 PPU normalized pivot via `slicePivotToUnity50Ppu`). */
  pivot?: { x: number; y: number };
}

export interface AseSliceSpec {
  name: string;
  keys: AseSliceKeySpec[];
}

export interface AsepriteDocument {
  width: number;
  height: number;
  colorDepth: AseColorDepth;
  transparentPaletteIndex: number;
  pixelsPerUnit: number;
  palette: AsePaletteColor[];
  layers: AseLayerSpec[];
  frames: AseFrameSpec[];
  tags: AseTagSpec[];
  slices: AseSliceSpec[];
}

const ASE_HEADER_MAGIC = 0xa5e0;
const ASE_FRAME_MAGIC = 0xf1fa;

const CHUNK_OLD_PALETTE = 0x0004;
const CHUNK_OLD_PALETTE2 = 0x0011;
const CHUNK_LAYER = 0x2004;
const CHUNK_CEL = 0x2005;
const CHUNK_FRAME_TAGS = 0x2018;
const CHUNK_PALETTE = 0x2019;
const CHUNK_SLICE = 0x2022;

export const SPELLSOURCE_OUTLINE_RGBA: [number, number, number, number] = [0x21, 0x21, 0x5c, 255];

export const DEFAULT_SPELLSOURCE_PALETTE: AsePaletteColor[] = [
  { r: 0, g: 0, b: 0, a: 0, name: "transparent" },
  { r: 0x21, g: 0x21, b: 0x5c, a: 255, name: "outline_navy" },
  { r: 0x3b, g: 0x32, b: 0x72, a: 255, name: "shadow_violet" },
  { r: 0x5e, g: 0x73, b: 0xb8, a: 255, name: "mid_steel" },
  { r: 0x9e, g: 0xc4, b: 0xf0, a: 255, name: "highlight_sky" },
  { r: 0xf4, g: 0xf1, b: 0xde, a: 255, name: "ivory" },
  { r: 0xe0, g: 0x7a, b: 0x5f, a: 255, name: "ember" },
  { r: 0xf2, g: 0xcc, b: 0x8f, a: 255, name: "gold" },
  { r: 0x81, g: 0xb2, b: 0x9a, a: 255, name: "jade" },
  { r: 0x9e, g: 0x2a, b: 0x2b, a: 255, name: "crimson" },
];

export function slicePivotToUnity50Ppu(
  key: AseSliceKeySpec
): { normalizedPivot: { x: number; y: number }; worldOffsetUnits: { x: number; y: number }; pixelsPerUnit: 50 } {
  const px = key.pivot?.x ?? key.width / 2;
  const py = key.pivot?.y ?? key.height / 2;
  const normX = key.width > 0 ? px / key.width : 0.5;
  const normY = key.height > 0 ? 1 - py / key.height : 0.5;
  return {
    normalizedPivot: { x: normX, y: normY },
    worldOffsetUnits: {
      x: px / 50,
      y: (key.height - py) / 50,
    },
    pixelsPerUnit: 50,
  };
}

/**
 * Scans an RGBA frame buffer (`width * height * 4`) for the opaque (`alpha > 0`) bounding silhouette
 * and computes the bottom-center 2:1 dimetric foot-grounding pivot `(Math.round((minX + maxX) / 2), maxY)`.
 * Falls back to `(Math.floor(width / 2), Math.floor(height * 0.85))` with `bounds: null` when blank.
 */
export function computeAutoDimetricFootPivot(
  rgba: Uint8Array,
  width: number,
  height: number
): {
  pivotX: number;
  pivotY: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
} {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  if (width > 0 && height > 0 && rgba.length >= width * height * 4) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const alpha = rgba[(y * width + x) * 4 + 3];
        if (alpha > 0) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
  }

  if (maxX < 0 || maxY < 0) {
    return {
      pivotX: Math.floor(width / 2),
      pivotY: Math.floor(height * 0.85),
      bounds: null,
    };
  }

  return {
    pivotX: Math.round((minX + maxX) / 2),
    pivotY: maxY,
    bounds: { minX, minY, maxX, maxY },
  };
}

/**
 * Immutably updates (or creates) the primary `0x2022` `50 PPU` foot-pivot slice chunk on an `AsepriteDocument`.
 */
export function setDocumentFootPivot(
  doc: AsepriteDocument,
  pivotX: number,
  pivotY: number
): AsepriteDocument {
  const maxX = Math.max(0, doc.width - 1);
  const maxY = Math.max(0, doc.height - 1);
  const clampedX = doc.width > 0 ? Math.max(0, Math.min(maxX, Math.round(pivotX))) : 0;
  const clampedY = doc.height > 0 ? Math.max(0, Math.min(maxY, Math.round(pivotY))) : 0;

  if (doc.slices.length > 0 && doc.slices[0].keys.length > 0) {
    const nextSlices = doc.slices.map((slice, sIdx) =>
      sIdx === 0
        ? {
            ...slice,
            keys: slice.keys.map((key, kIdx) =>
              kIdx === 0
                ? {
                    ...key,
                    pivot: {
                      x: clampedX - key.x,
                      y: clampedY - key.y,
                    },
                  }
                : key
            ),
          }
        : slice
    );
    return {
      ...doc,
      pixelsPerUnit: 50,
      slices: nextSlices,
    };
  }

  const defaultSliceName = doc.tags?.[0]?.name?.trim() || "origin_50ppu";
  return {
    ...doc,
    pixelsPerUnit: 50,
    slices: [
      {
        name: defaultSliceName,
        keys: [
          {
            frameNumber: 0,
            x: 0,
            y: 0,
            width: doc.width,
            height: doc.height,
            pivot: {
              x: clampedX,
              y: clampedY,
            },
          },
        ],
      },
      ...doc.slices.slice(1),
    ],
  };
}

/**
 * Computes the 4 diamond vertices (`top`, `right`, `bottom`, `left`) of a 2:1 dimetric ground tile
 * (`tileWidth x tileWidth/2`) centered on `(centerX, centerY)`.
 */
export function computeDimetric2to1Diamond(
  centerX: number,
  centerY: number,
  tileWidth: number
): {
  top: { x: number; y: number };
  right: { x: number; y: number };
  bottom: { x: number; y: number };
  left: { x: number; y: number };
  tileWidth: number;
  tileHeight: number;
} {
  const halfW = tileWidth / 2;
  const tileHeight = tileWidth / 2;
  const halfH = tileHeight / 2;
  return {
    top: { x: centerX, y: centerY - halfH },
    right: { x: centerX + halfW, y: centerY },
    bottom: { x: centerX, y: centerY + halfH },
    left: { x: centerX - halfW, y: centerY },
    tileWidth,
    tileHeight,
  };
}

export function createBlankAsepriteDocument(params?: {
  width?: number;
  height?: number;
  colorDepth?: AseColorDepth;
  withFootPivotSlice?: boolean;
}): AsepriteDocument {
  const width = params?.width ?? 64;
  const height = params?.height ?? 64;
  const colorDepth = params?.colorDepth ?? 32;
  const withFootPivotSlice = params?.withFootPivotSlice ?? true;

  return {
    width,
    height,
    colorDepth,
    transparentPaletteIndex: 0,
    pixelsPerUnit: 50,
    palette: [...DEFAULT_SPELLSOURCE_PALETTE],
    layers: [
      {
        name: "Base",
        visible: true,
        editable: true,
        isGroup: false,
        layerType: 0,
        flags: 3,
        childLevel: 0,
        blendMode: 0,
        opacity: 255,
      },
    ],
    frames: [
      {
        durationMs: celDurationMs(0),
        cels: [
          {
            layerIndex: 0,
            x: 0,
            y: 0,
            width,
            height,
            opacity: 255,
            rgba: new Uint8Array(width * height * 4),
          },
        ],
      },
    ],
    tags: [{ name: "Idle", from: 0, to: 0, loopDirection: "Forward", color: [94, 115, 184] }],
    slices: withFootPivotSlice
      ? [
          {
            name: "origin_50ppu",
            keys: [
              {
                frameNumber: 0,
                x: 0,
                y: 0,
                width,
                height,
                pivot: {
                  x: Math.floor(width / 2),
                  y: height - 1,
                },
              },
            ],
          },
        ]
      : [],
  };
}

/**
 * Clean-room MIT-compatible Aseprite 1.3 binary reader (`Uint8Array` + `DataView` + `fflate`),
 * browser- and Node-safe, supporting 32bpp RGBA, 16bpp Grayscale, and 8bpp Indexed,
 * nested `0x2004` layer groups (`isGroup`, `childLevel`), raw/linked/zlib `0x2005` cels,
 * `0x2018` frame tags, `0x2019` palettes, and `0x2022` slices with `50 PPU` pivots.
 */
export function readAsepriteDocument(input: Uint8Array | ArrayBuffer): AsepriteDocument {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 128) {
    throw new Error(`Invalid Aseprite buffer: shorter than 128-byte header (${bytes.byteLength})`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint16(4, true);
  if (magic !== ASE_HEADER_MAGIC) {
    throw new Error(`Invalid Aseprite header magic: 0x${magic.toString(16)}`);
  }

  const frameCount = view.getUint16(6, true);
  const width = view.getUint16(8, true);
  const height = view.getUint16(10, true);
  const colorDepthRaw = view.getUint16(12, true);
  if (colorDepthRaw !== 32 && colorDepthRaw !== 16 && colorDepthRaw !== 8) {
    throw new Error(`Unsupported Aseprite color depth: ${colorDepthRaw}`);
  }
  const colorDepth = colorDepthRaw as AseColorDepth;
  const transparentPaletteIndex = view.getUint8(28);
  const headerNumColors = view.getUint16(32, true) || 256;

  const decoder = getUtf8Decoder();
  const palette: AsePaletteColor[] = Array.from({ length: Math.max(headerNumColors, 256) }, (_, i) => ({
    r: 0,
    g: 0,
    b: 0,
    a: i === transparentPaletteIndex && colorDepth === 8 ? 0 : 255,
  }));
  let highestPaletteIdx = -1;

  const layers: AseLayerSpec[] = [];
  const tags: AseTagSpec[] = [];
  const slices: AseSliceSpec[] = [];

  interface RawParsedCel {
    layerIndex: number;
    x: number;
    y: number;
    opacity: number;
    celType: number;
    linkedFrame?: number;
    width: number;
    height: number;
    rawPixels?: Uint8Array;
  }

  const rawFrames: { durationMs: number; rawCels: RawParsedCel[] }[] = [];

  let offset = 128;
  for (let f = 0; f < frameCount && offset + 16 <= bytes.byteLength; f++) {
    const frameBytes = view.getUint32(offset, true);
    const frameMagic = view.getUint16(offset + 4, true);
    if (frameMagic !== ASE_FRAME_MAGIC) {
      throw new Error(`Invalid Aseprite frame magic at frame ${f}: 0x${frameMagic.toString(16)}`);
    }
    const oldChunks = view.getUint16(offset + 6, true);
    const durationMs = view.getUint16(offset + 8, true) || 100;
    const newChunks = view.getUint32(offset + 12, true);
    const numChunks = newChunks !== 0 ? newChunks : oldChunks;

    const rawCels: RawParsedCel[] = [];
    let chunkOffset = offset + 16;

    for (let c = 0; c < numChunks && chunkOffset + 6 <= offset + frameBytes; c++) {
      const chunkLength = view.getUint32(chunkOffset, true);
      const chunkType = view.getUint16(chunkOffset + 4, true);
      const dStart = chunkOffset + 6;
      const dEnd = Math.min(bytes.byteLength, chunkOffset + chunkLength);

      if (chunkType === CHUNK_LAYER) {
        const flags = view.getUint16(dStart, true);
        const layerTypeRaw = view.getUint16(dStart + 2, true);
        const childLevel = view.getUint16(dStart + 4, true);
        const blendMode = view.getUint16(dStart + 10, true);
        const opacity = view.getUint8(dStart + 12);
        const nameLen = view.getUint16(dStart + 16, true);
        const name = decoder.decode(bytes.subarray(dStart + 18, dStart + 18 + nameLen));
        const normalizedLayerType: 0 | 1 = layerTypeRaw === 1 ? 1 : 0;
        layers.push({
          name,
          visible: (flags & 1) !== 0,
          editable: (flags & 2) !== 0,
          isGroup: normalizedLayerType === 1,
          layerType: normalizedLayerType,
          flags,
          childLevel,
          blendMode,
          opacity,
        });
      } else if (chunkType === CHUNK_PALETTE) {
        const numEntries = view.getUint32(dStart, true);
        const firstIndex = view.getUint32(dStart + 4, true);
        const lastIndex = view.getUint32(dStart + 8, true);
        let pOff = dStart + 20;
        const count = Math.min(numEntries, lastIndex - firstIndex + 1);
        for (let i = 0; i < count && pOff + 6 <= dEnd; i++) {
          const entryFlags = view.getUint16(pOff, true);
          const r = view.getUint8(pOff + 2);
          const g = view.getUint8(pOff + 3);
          const b = view.getUint8(pOff + 4);
          const a = view.getUint8(pOff + 5);
          pOff += 6;
          let colorName: string | undefined;
          if ((entryFlags & 1) !== 0 && pOff + 2 <= dEnd) {
            const nLen = view.getUint16(pOff, true);
            colorName = decoder.decode(bytes.subarray(pOff + 2, pOff + 2 + nLen));
            pOff += 2 + nLen;
          }
          const idx = firstIndex + i;
          while (palette.length <= idx) {
            palette.push({ r: 0, g: 0, b: 0, a: 255 });
          }
          palette[idx] = { r, g, b, a, ...(colorName ? { name: colorName } : {}) };
          if (idx > highestPaletteIdx) highestPaletteIdx = idx;
        }
      } else if (chunkType === CHUNK_OLD_PALETTE || chunkType === CHUNK_OLD_PALETTE2) {
        if (highestPaletteIdx < 0) {
          const packets = view.getUint16(dStart, true);
          let pOff = dStart + 2;
          let colorIdx = 0;
          for (let p = 0; p < packets && pOff + 2 <= dEnd; p++) {
            colorIdx += view.getUint8(pOff);
            let count = view.getUint8(pOff + 1);
            if (count === 0) count = 256;
            pOff += 2;
            for (let i = 0; i < count && pOff + 3 <= dEnd; i++) {
              const r = view.getUint8(pOff);
              const g = view.getUint8(pOff + 1);
              const b = view.getUint8(pOff + 2);
              pOff += 3;
              if (colorIdx < palette.length) {
                palette[colorIdx] = {
                  r,
                  g,
                  b,
                  a: colorIdx === transparentPaletteIndex && colorDepth === 8 ? 0 : 255,
                };
                if (colorIdx > highestPaletteIdx) highestPaletteIdx = colorIdx;
              }
              colorIdx++;
            }
          }
        }
      } else if (chunkType === CHUNK_FRAME_TAGS) {
        const tagCount = view.getUint16(dStart, true);
        let tOff = dStart + 10;
        for (let t = 0; t < tagCount && tOff + 19 <= dEnd; t++) {
          const from = view.getUint16(tOff, true);
          const to = view.getUint16(tOff + 2, true);
          const loopByte = view.getUint8(tOff + 4);
          const cr = view.getUint8(tOff + 13);
          const cg = view.getUint8(tOff + 14);
          const cb = view.getUint8(tOff + 15);
          const nameLen = view.getUint16(tOff + 17, true);
          const name = decoder.decode(bytes.subarray(tOff + 19, tOff + 19 + nameLen));
          tOff += 19 + nameLen;
          const loopDirection: AseLoopDirection =
            loopByte === 1
              ? "Reverse"
              : loopByte === 2
              ? "PingPong"
              : loopByte === 3
              ? "PingPongReverse"
              : "Forward";
          tags.push({ name, from, to, loopDirection, color: [cr, cg, cb] });
        }
      } else if (chunkType === CHUNK_SLICE) {
        const numKeys = view.getUint32(dStart, true);
        const sFlags = view.getUint32(dStart + 4, true);
        const nameLen = view.getUint16(dStart + 12, true);
        const sName = decoder.decode(bytes.subarray(dStart + 14, dStart + 14 + nameLen));
        let kOff = dStart + 14 + nameLen;
        const keys: AseSliceKeySpec[] = [];
        for (let k = 0; k < numKeys && kOff + 20 <= dEnd; k++) {
          const frameNumber = view.getUint32(kOff, true);
          const x = view.getInt32(kOff + 4, true);
          const y = view.getInt32(kOff + 8, true);
          const sw = view.getUint32(kOff + 12, true);
          const sh = view.getUint32(kOff + 16, true);
          kOff += 20;
          const keyObj: AseSliceKeySpec = {
            frameNumber,
            x,
            y,
            width: sw,
            height: sh,
          };
          if ((sFlags & 1) !== 0 && kOff + 16 <= dEnd) {
            keyObj.center = {
              x: view.getInt32(kOff, true),
              y: view.getInt32(kOff + 4, true),
              width: view.getUint32(kOff + 8, true),
              height: view.getUint32(kOff + 12, true),
            };
            kOff += 16;
          }
          if ((sFlags & 2) !== 0 && kOff + 8 <= dEnd) {
            keyObj.pivot = {
              x: view.getInt32(kOff, true),
              y: view.getInt32(kOff + 4, true),
            };
            kOff += 8;
          }
          keys.push(keyObj);
        }
        slices.push({ name: sName, keys });
      } else if (chunkType === CHUNK_CEL) {
        const layerIndex = view.getUint16(dStart, true);
        const x = view.getInt16(dStart + 2, true);
        const y = view.getInt16(dStart + 4, true);
        const opacity = view.getUint8(dStart + 6);
        const celType = view.getUint16(dStart + 7, true);
        if (celType === 1) {
          const linkedFrame = view.getUint16(dStart + 16, true);
          rawCels.push({ layerIndex, x, y, opacity, celType, linkedFrame, width: 0, height: 0 });
        } else if (celType === 0 || celType === 2) {
          const cw = view.getUint16(dStart + 16, true);
          const ch = view.getUint16(dStart + 18, true);
          const payload = bytes.subarray(dStart + 20, dEnd);
          const rawPixels = celType === 2 ? unzlibSync(payload) : new Uint8Array(payload);
          rawCels.push({ layerIndex, x, y, opacity, celType, width: cw, height: ch, rawPixels });
        }
      }

      chunkOffset += chunkLength;
    }

    rawFrames.push({ durationMs, rawCels });
    offset += frameBytes;
  }

  const decodePixelsToRgba = (rawPixels: Uint8Array | undefined, cw: number, ch: number): Uint8Array => {
    const rgba = new Uint8Array(cw * ch * 4);
    if (!rawPixels || cw <= 0 || ch <= 0) return rgba;
    if (colorDepth === 32) {
      rgba.set(rawPixels.subarray(0, rgba.length));
      return rgba;
    }
    if (colorDepth === 16) {
      for (let i = 0, p = 0; i + 1 < rawPixels.length && p + 3 < rgba.length; i += 2, p += 4) {
        const v = rawPixels[i];
        rgba[p] = v;
        rgba[p + 1] = v;
        rgba[p + 2] = v;
        rgba[p + 3] = rawPixels[i + 1];
      }
      return rgba;
    }
    // 8bpp Indexed
    for (let i = 0, p = 0; i < rawPixels.length && p + 3 < rgba.length; i++, p += 4) {
      const idx = rawPixels[i];
      if (idx === transparentPaletteIndex) {
        rgba[p] = 0;
        rgba[p + 1] = 0;
        rgba[p + 2] = 0;
        rgba[p + 3] = 0;
      } else {
        const col = palette[idx] ?? { r: 0, g: 0, b: 0, a: 255 };
        rgba[p] = col.r;
        rgba[p + 1] = col.g;
        rgba[p + 2] = col.b;
        rgba[p + 3] = col.a;
      }
    }
    return rgba;
  };

  const resolveRawCel = (frameIdx: number, cel: RawParsedCel): RawParsedCel => {
    if (cel.celType === 1 && cel.linkedFrame !== undefined && cel.linkedFrame < rawFrames.length) {
      const linked = rawFrames[cel.linkedFrame].rawCels.find(
        (c) => c.layerIndex === cel.layerIndex
      );
      if (linked) return resolveRawCel(cel.linkedFrame, linked);
    }
    return cel;
  };

  const frames: AseFrameSpec[] = rawFrames.map((rf, fIdx) => ({
    durationMs: rf.durationMs,
    cels: rf.rawCels.map((rc) => {
      const resolved = resolveRawCel(fIdx, rc);
      return {
        layerIndex: rc.layerIndex,
        x: resolved.x,
        y: resolved.y,
        width: resolved.width,
        height: resolved.height,
        opacity: rc.opacity,
        ...(rc.celType === 1 ? { linkedFrame: rc.linkedFrame } : {}),
        rgba: decodePixelsToRgba(resolved.rawPixels, resolved.width, resolved.height),
      };
    }),
  }));

  const trimmedPalette =
    highestPaletteIdx >= 0
      ? palette.slice(0, highestPaletteIdx + 1)
      : [...DEFAULT_SPELLSOURCE_PALETTE];

  return {
    width,
    height,
    colorDepth,
    transparentPaletteIndex,
    pixelsPerUnit: 50,
    palette: trimmedPalette,
    layers,
    frames,
    tags,
    slices,
  };
}

class BinaryChunkBuilder {
  private chunks: Uint8Array[] = [];
  private totalBytes = 0;

  pushBytes(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.totalBytes += bytes.byteLength;
  }

  pushChunk(chunkType: number, payload: Uint8Array): void {
    const header = new Uint8Array(6);
    const dv = new DataView(header.buffer);
    dv.setUint32(0, 6 + payload.byteLength, true);
    dv.setUint16(4, chunkType, true);
    this.pushBytes(header);
    this.pushBytes(payload);
  }

  toUint8Array(): Uint8Array {
    const out = new Uint8Array(this.totalBytes);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  get count(): number {
    return this.chunks.length / 2;
  }
}

function findNearestPaletteIndex(
  r: number,
  g: number,
  b: number,
  a: number,
  palette: AsePaletteColor[],
  transparentIndex: number
): number {
  if (a < 16) {
    return transparentIndex;
  }
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < Math.min(256, palette.length); i++) {
    if (i === transparentIndex) continue;
    const p = palette[i];
    if (p.r === r && p.g === g && p.b === b && p.a === a) {
      return i;
    }
    const dr = p.r - r;
    const dg = p.g - g;
    const db = p.b - b;
    const da = p.a - a;
    const dist = dr * dr + dg * dg + db * db + da * da;
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Clean-room MIT-compatible Aseprite 1.3 binary writer (`32bpp` RGBA & `8bpp` Indexed),
 * writing `0x2019` palette, nested `0x2004` layer groups (`layerType = 1`, `childLevel`),
 * zlib-compressed `0x2005` cels, `0x2018` frame tags, and `0x2022` slices with `50 PPU` pivots!
 * Round-trips losslessly with both `readAsepriteDocument` AND `parseAsepriteBuffer` (`aseprite-importer.ts`).
 */
export function writeAsepriteDocument(doc: AsepriteDocument): Uint8Array {
  const encoder = getUtf8Encoder();
  const colorDepth: AseColorDepth = doc.colorDepth ?? 32;
  const palette =
    doc.palette && doc.palette.length > 0 ? doc.palette.slice(0, 256) : DEFAULT_SPELLSOURCE_PALETTE;
  const transparentIndex = doc.transparentPaletteIndex ?? 0;

  const frameBuffers: Uint8Array[] = [];

  for (let f = 0; f < doc.frames.length; f++) {
    const frame = doc.frames[f];
    const chunkBuilder = new BinaryChunkBuilder();
    let numChunks = 0;

    if (f === 0) {
      // 1. 0x2019 Palette Chunk
      const entryBuffers: Uint8Array[] = [];
      for (const entry of palette) {
        const nameBytes = entry.name ? encoder.encode(entry.name) : null;
        const eBuf = new Uint8Array(6 + (nameBytes ? 2 + nameBytes.byteLength : 0));
        const eDv = new DataView(eBuf.buffer);
        eDv.setUint16(0, nameBytes ? 1 : 0, true);
        eDv.setUint8(2, entry.r & 0xff);
        eDv.setUint8(3, entry.g & 0xff);
        eDv.setUint8(4, entry.b & 0xff);
        eDv.setUint8(5, entry.a & 0xff);
        if (nameBytes) {
          eDv.setUint16(6, nameBytes.byteLength, true);
          eBuf.set(nameBytes, 8);
        }
        entryBuffers.push(eBuf);
      }
      const entriesTotal = entryBuffers.reduce((s, b) => s + b.byteLength, 0);
      const palPayload = new Uint8Array(20 + entriesTotal);
      const palDv = new DataView(palPayload.buffer);
      palDv.setUint32(0, palette.length, true);
      palDv.setUint32(4, 0, true);
      palDv.setUint32(8, Math.max(0, palette.length - 1), true);
      let pOff = 20;
      for (const eb of entryBuffers) {
        palPayload.set(eb, pOff);
        pOff += eb.byteLength;
      }
      chunkBuilder.pushChunk(CHUNK_PALETTE, palPayload);
      numChunks++;

      // 2. 0x2004 Layer Chunks (preserving nested groups via layerType=0|1, childLevel & flags)
      for (const layer of doc.layers) {
        const nameBytes = encoder.encode(layer.name);
        const lPayload = new Uint8Array(18 + nameBytes.byteLength);
        const lDv = new DataView(lPayload.buffer);
        const preservedUpperFlags = (layer.flags ?? 0) & ~0x3;
        const flags =
          preservedUpperFlags | (layer.visible ? 1 : 0) | (layer.editable !== false ? 2 : 0);
        const resolvedIsGroup =
          layer.layerType !== undefined ? layer.layerType === 1 : Boolean(layer.isGroup);
        lDv.setUint16(0, flags & 0xffff, true);
        lDv.setUint16(2, resolvedIsGroup ? 1 : 0, true);
        lDv.setUint16(4, layer.childLevel ?? 0, true);
        lDv.setUint16(6, 0, true);
        lDv.setUint16(8, 0, true);
        lDv.setUint16(10, layer.blendMode ?? 0, true);
        lDv.setUint8(12, Math.max(0, Math.min(255, layer.opacity ?? 255)));
        lDv.setUint16(16, nameBytes.byteLength, true);
        lPayload.set(nameBytes, 18);
        chunkBuilder.pushChunk(CHUNK_LAYER, lPayload);
        numChunks++;
      }

      // 3. 0x2018 Frame Tags Chunk
      if (doc.tags && doc.tags.length > 0) {
        const tagItemBuffers: Uint8Array[] = [];
        for (const tag of doc.tags) {
          const nameBytes = encoder.encode(tag.name);
          const tBuf = new Uint8Array(19 + nameBytes.byteLength);
          const tDv = new DataView(tBuf.buffer);
          tDv.setUint16(0, tag.from, true);
          tDv.setUint16(2, tag.to, true);
          const loopByte =
            tag.loopDirection === "Reverse"
              ? 1
              : tag.loopDirection === "PingPong"
              ? 2
              : tag.loopDirection === "PingPongReverse"
              ? 3
              : 0;
          tDv.setUint8(4, loopByte);
          tDv.setUint16(5, 0, true);
          const [cr, cg, cb] = tag.color ?? [94, 115, 184];
          tDv.setUint8(13, cr & 0xff);
          tDv.setUint8(14, cg & 0xff);
          tDv.setUint8(15, cb & 0xff);
          tDv.setUint8(16, 0);
          tDv.setUint16(17, nameBytes.byteLength, true);
          tBuf.set(nameBytes, 19);
          tagItemBuffers.push(tBuf);
        }
        const tagsBodyLen = tagItemBuffers.reduce((s, b) => s + b.byteLength, 0);
        const tagsPayload = new Uint8Array(10 + tagsBodyLen);
        const tagsDv = new DataView(tagsPayload.buffer);
        tagsDv.setUint16(0, doc.tags.length, true);
        let tOff = 10;
        for (const tb of tagItemBuffers) {
          tagsPayload.set(tb, tOff);
          tOff += tb.byteLength;
        }
        chunkBuilder.pushChunk(CHUNK_FRAME_TAGS, tagsPayload);
        numChunks++;
      }

      // 4. 0x2022 Slice Chunks (with 9-patch center & 50 PPU pivot!)
      for (const slice of doc.slices ?? []) {
        const nameBytes = encoder.encode(slice.name);
        const hasCenter = slice.keys.some((k) => Boolean(k.center));
        const hasPivot = slice.keys.some((k) => Boolean(k.pivot));
        const sFlags = (hasCenter ? 1 : 0) | (hasPivot ? 2 : 0);
        const perKeyBytes = 20 + (hasCenter ? 16 : 0) + (hasPivot ? 8 : 0);
        const sPayload = new Uint8Array(14 + nameBytes.byteLength + slice.keys.length * perKeyBytes);
        const sDv = new DataView(sPayload.buffer);
        sDv.setUint32(0, slice.keys.length, true);
        sDv.setUint32(4, sFlags, true);
        sDv.setUint32(8, 0, true);
        sDv.setUint16(12, nameBytes.byteLength, true);
        sPayload.set(nameBytes, 14);

        let kOff = 14 + nameBytes.byteLength;
        for (const key of slice.keys) {
          sDv.setUint32(kOff, key.frameNumber ?? 0, true);
          sDv.setInt32(kOff + 4, key.x, true);
          sDv.setInt32(kOff + 8, key.y, true);
          sDv.setUint32(kOff + 12, key.width, true);
          sDv.setUint32(kOff + 16, key.height, true);
          kOff += 20;
          if (hasCenter) {
            const center = key.center ?? { x: 0, y: 0, width: key.width, height: key.height };
            sDv.setInt32(kOff, center.x, true);
            sDv.setInt32(kOff + 4, center.y, true);
            sDv.setUint32(kOff + 8, center.width, true);
            sDv.setUint32(kOff + 12, center.height, true);
            kOff += 16;
          }
          if (hasPivot) {
            const pivot = key.pivot ?? {
              x: Math.floor(key.width / 2),
              y: Math.floor(key.height / 2),
            };
            sDv.setInt32(kOff, pivot.x, true);
            sDv.setInt32(kOff + 4, pivot.y, true);
            kOff += 8;
          }
        }
        chunkBuilder.pushChunk(CHUNK_SLICE, sPayload);
        numChunks++;
      }
    }

    // 5. 0x2005 Cel Chunks
    for (const cel of frame.cels) {
      const layer = doc.layers[cel.layerIndex];
      const layerIsGroup =
        layer !== undefined && (layer.layerType !== undefined ? layer.layerType === 1 : layer.isGroup);
      if (layerIsGroup) continue;

      if (cel.linkedFrame !== undefined && cel.linkedFrame !== f) {
        const cPayload = new Uint8Array(18);
        const cDv = new DataView(cPayload.buffer);
        cDv.setUint16(0, cel.layerIndex, true);
        cDv.setInt16(2, cel.x, true);
        cDv.setInt16(4, cel.y, true);
        cDv.setUint8(6, Math.max(0, Math.min(255, cel.opacity ?? 255)));
        cDv.setUint16(7, 1, true); // Linked Cel
        cDv.setUint16(16, cel.linkedFrame, true);
        chunkBuilder.pushChunk(CHUNK_CEL, cPayload);
        numChunks++;
        continue;
      }

      if (cel.width <= 0 || cel.height <= 0) continue;

      let rawPixelBytes: Uint8Array;
      if (colorDepth === 32) {
        rawPixelBytes = cel.rgba;
      } else if (colorDepth === 16) {
        rawPixelBytes = new Uint8Array(cel.width * cel.height * 2);
        for (let i = 0, p = 0; p + 3 < cel.rgba.length; i += 2, p += 4) {
          rawPixelBytes[i] = Math.round(
            0.299 * cel.rgba[p] + 0.587 * cel.rgba[p + 1] + 0.114 * cel.rgba[p + 2]
          );
          rawPixelBytes[i + 1] = cel.rgba[p + 3];
        }
      } else {
        rawPixelBytes = new Uint8Array(cel.width * cel.height);
        for (let i = 0, p = 0; i < rawPixelBytes.length && p + 3 < cel.rgba.length; i++, p += 4) {
          rawPixelBytes[i] = findNearestPaletteIndex(
            cel.rgba[p],
            cel.rgba[p + 1],
            cel.rgba[p + 2],
            cel.rgba[p + 3],
            palette,
            transparentIndex
          );
        }
      }

      const compressed = zlibSync(rawPixelBytes, { level: 6 });
      const cPayload = new Uint8Array(20 + compressed.byteLength);
      const cDv = new DataView(cPayload.buffer);
      cDv.setUint16(0, cel.layerIndex, true);
      cDv.setInt16(2, cel.x, true);
      cDv.setInt16(4, cel.y, true);
      cDv.setUint8(6, Math.max(0, Math.min(255, cel.opacity ?? 255)));
      cDv.setUint16(7, 2, true); // Zlib Compressed Image
      cDv.setUint16(16, cel.width, true);
      cDv.setUint16(18, cel.height, true);
      cPayload.set(compressed, 20);
      chunkBuilder.pushChunk(CHUNK_CEL, cPayload);
      numChunks++;
    }

    const chunksBytes = chunkBuilder.toUint8Array();
    const frameBuf = new Uint8Array(16 + chunksBytes.byteLength);
    const fDv = new DataView(frameBuf.buffer);
    fDv.setUint32(0, frameBuf.byteLength, true);
    fDv.setUint16(4, ASE_FRAME_MAGIC, true);
    fDv.setUint16(6, Math.min(0xffff, numChunks), true);
    fDv.setUint16(8, Math.max(1, Math.min(0xffff, frame.durationMs || 100)), true);
    fDv.setUint32(12, numChunks, true);
    frameBuf.set(chunksBytes, 16);
    frameBuffers.push(frameBuf);
  }

  const framesTotal = frameBuffers.reduce((s, b) => s + b.byteLength, 0);
  const totalSize = 128 + framesTotal;
  const out = new Uint8Array(totalSize);
  const hDv = new DataView(out.buffer);
  hDv.setUint32(0, totalSize, true);
  hDv.setUint16(4, ASE_HEADER_MAGIC, true);
  hDv.setUint16(6, doc.frames.length, true);
  hDv.setUint16(8, doc.width, true);
  hDv.setUint16(10, doc.height, true);
  hDv.setUint16(12, colorDepth, true);
  hDv.setUint32(14, 1, true); // Layer opacity valid
  hDv.setUint16(18, doc.frames[0]?.durationMs ?? 100, true);
  hDv.setUint8(28, colorDepth === 8 ? transparentIndex : 0);
  hDv.setUint16(32, palette.length === 256 ? 0 : palette.length, true);
  hDv.setUint8(34, 1);
  hDv.setUint8(35, 1);
  hDv.setUint16(40, 16, true);
  hDv.setUint16(42, 16, true);

  let pos = 128;
  for (const fb of frameBuffers) {
    out.set(fb, pos);
    pos += fb.byteLength;
  }

  return out;
}

export function isLayerHierarchyVisible(layers: AseLayerSpec[], layerIdx: number): boolean {
  const layer = layers[layerIdx];
  if (!layer || !layer.visible) return false;
  const layerIsGroup = layer.layerType !== undefined ? layer.layerType === 1 : layer.isGroup;
  if (layerIsGroup) return false;
  let currentLevel = layer.childLevel;
  for (let i = layerIdx - 1; i >= 0 && currentLevel > 0; i--) {
    if (layers[i].childLevel < currentLevel) {
      if (!layers[i].visible) return false;
      currentLevel = layers[i].childLevel;
    }
  }
  return true;
}

export function compositeFrameToRgba(doc: AsepriteDocument, frameIndex: number): Uint8Array {
  const out = new Uint8Array(doc.width * doc.height * 4);
  const frame = doc.frames[frameIndex];
  if (!frame) return out;

  const sorted = [...frame.cels].sort((a, b) => a.layerIndex - b.layerIndex);
  for (const cel of sorted) {
    if (!isLayerHierarchyVisible(doc.layers, cel.layerIndex)) continue;
    const layer = doc.layers[cel.layerIndex];
    const opacityMul = ((layer?.opacity ?? 255) / 255) * ((cel.opacity ?? 255) / 255);

    for (let cy = 0; cy < cel.height; cy++) {
      const dy = cel.y + cy;
      if (dy < 0 || dy >= doc.height) continue;
      for (let cx = 0; cx < cel.width; cx++) {
        const dx = cel.x + cx;
        if (dx < 0 || dx >= doc.width) continue;
        const sOff = (cy * cel.width + cx) * 4;
        const sa = (cel.rgba[sOff + 3] / 255) * opacityMul;
        if (sa <= 0) continue;

        const dOff = (dy * doc.width + dx) * 4;
        const ba = out[dOff + 3] / 255;
        const outA = sa + ba * (1 - sa);
        if (outA <= 0) continue;

        out[dOff] = Math.round((cel.rgba[sOff] * sa + out[dOff] * ba * (1 - sa)) / outA);
        out[dOff + 1] = Math.round(
          (cel.rgba[sOff + 1] * sa + out[dOff + 1] * ba * (1 - sa)) / outA
        );
        out[dOff + 2] = Math.round(
          (cel.rgba[sOff + 2] * sa + out[dOff + 2] * ba * (1 - sa)) / outA
        );
        out[dOff + 3] = Math.round(outA * 255);
      }
    }
  }
  return out;
}

/**
 * Adds a crisp 1px Spellsource `#21215c` perimeter outline around non-transparent pixels
 * in a cel RGBA buffer without overwriting existing interior pixels.
 */
export function apply1pxOutlineToRgba(
  src: Uint8Array,
  width: number,
  height: number,
  outlineColor: [number, number, number, number] = SPELLSOURCE_OUTLINE_RGBA
): Uint8Array {
  const out = new Uint8Array(src);
  const dirs = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 4;
      if (src[off + 3] > 0) continue;
      let touchesOpaque = false;
      for (const [dx, dy] of dirs) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          if (src[(ny * width + nx) * 4 + 3] > 16) {
            touchesOpaque = true;
            break;
          }
        }
      }
      if (touchesOpaque) {
        out[off] = outlineColor[0];
        out[off + 1] = outlineColor[1];
        out[off + 2] = outlineColor[2];
        out[off + 3] = outlineColor[3];
      }
    }
  }
  return out;
}

export function packFramesToSpriteSheetRgba(doc: AsepriteDocument): {
  rgba: Uint8Array;
  sheetWidth: number;
  sheetHeight: number;
  gridCols: number;
  gridRows: number;
} {
  const frameCount = Math.max(1, doc.frames.length);
  const gridCols = Math.ceil(Math.sqrt(frameCount));
  const gridRows = Math.ceil(frameCount / gridCols);
  const sheetWidth = gridCols * doc.width;
  const sheetHeight = gridRows * doc.height;
  const rgba = new Uint8Array(sheetWidth * sheetHeight * 4);

  for (let f = 0; f < frameCount; f++) {
    const col = f % gridCols;
    const row = Math.floor(f / gridCols);
    const frameRgba = compositeFrameToRgba(doc, f);
    for (let y = 0; y < doc.height; y++) {
      const dstY = row * doc.height + y;
      const srcRowStart = y * doc.width * 4;
      const dstRowStart = (dstY * sheetWidth + col * doc.width) * 4;
      rgba.set(frameRgba.subarray(srcRowStart, srcRowStart + doc.width * 4), dstRowStart);
    }
  }

  return { rgba, sheetWidth, sheetHeight, gridCols, gridRows };
}

export function buildUnityInlineSpriteSheetMetadata(
  doc: AsepriteDocument,
  base64Png: string,
  name = "authoring_sprite_sheet"
): InlineSpriteSheetSpec {
  const frameCount = Math.max(1, doc.frames.length);
  const gridCols = Math.ceil(Math.sqrt(frameCount));
  const gridRows = Math.ceil(frameCount / gridCols);
  const firstSliceKey = doc.slices[0]?.keys[0];
  const unityPivot = firstSliceKey
    ? slicePivotToUnity50Ppu(firstSliceKey).normalizedPivot
    : { x: 0.5, y: 0.02 };
  const avgDuration =
    doc.frames.reduce((s, f) => s + (f.durationMs || 100), 0) / frameCount;

  return {
    name,
    base64Png,
    gridCols,
    gridRows,
    frameCount,
    fps: Math.max(1, Math.round(1000 / avgDuration)),
    pixelsPerUnit: 50,
    pivotX: unityPivot.x,
    pivotY: unityPivot.y,
  };
}

function toHexByte(v: number): string {
  return Math.max(0, Math.min(255, Math.round(v)))
    .toString(16)
    .padStart(2, "0");
}

export function cloneAsepriteDocument(doc: AsepriteDocument): AsepriteDocument {
  return {
    width: doc.width,
    height: doc.height,
    colorDepth: doc.colorDepth,
    transparentPaletteIndex: doc.transparentPaletteIndex,
    pixelsPerUnit: doc.pixelsPerUnit,
    palette: doc.palette.map((p) => ({ ...p })),
    layers: doc.layers.map((l) => ({ ...l })),
    frames: doc.frames.map((f) => ({
      durationMs: f.durationMs,
      cels: f.cels.map((c) => ({
        ...c,
        rgba: new Uint8Array(c.rgba),
      })),
    })),
    tags: doc.tags.map((t) => ({
      ...t,
      ...(t.color ? { color: [...t.color] as [number, number, number] } : {}),
    })),
    slices: doc.slices.map((s) => ({
      name: s.name,
      keys: s.keys.map((k) => ({
        ...k,
        ...(k.center ? { center: { ...k.center } } : {}),
        ...(k.pivot ? { pivot: { ...k.pivot } } : {}),
      })),
    })),
  };
}

export function inspectAsepriteDocument(doc: AsepriteDocument) {
  return {
    width: doc.width,
    height: doc.height,
    colorDepth: doc.colorDepth,
    pixelsPerUnit: doc.pixelsPerUnit ?? 50,
    transparentPaletteIndex: doc.transparentPaletteIndex,
    layers: doc.layers.map((l, idx) => ({
      index: idx,
      name: l.name,
      visible: l.visible,
      editable: l.editable !== false,
      isGroup: l.layerType !== undefined ? l.layerType === 1 : Boolean(l.isGroup),
      childLevel: l.childLevel ?? 0,
      opacity: l.opacity ?? 255,
    })),
    frames: doc.frames.map((f, idx) => ({
      index: idx,
      durationMs: f.durationMs || 100,
      celLayerIndices: f.cels.map((c) => c.layerIndex),
    })),
    tags: doc.tags.map((t) => ({
      name: t.name,
      from: t.from,
      to: t.to,
      loopDirection: t.loopDirection,
      ...(t.color ? { color: [...t.color] as [number, number, number] } : {}),
    })),
    palette: doc.palette.map((c, idx) => ({
      index: idx,
      r: c.r,
      g: c.g,
      b: c.b,
      a: c.a,
      hex: `#${toHexByte(c.r)}${toHexByte(c.g)}${toHexByte(c.b)}`,
      ...(c.name ? { name: c.name } : {}),
    })),
    slices: doc.slices.map((s) => ({
      name: s.name,
      keys: s.keys.map((k) => ({
        frameNumber: k.frameNumber,
        x: k.x,
        y: k.y,
        width: k.width,
        height: k.height,
        ...(k.pivot ? { pivot: { ...k.pivot } } : {}),
        normalizedPivot50Ppu: slicePivotToUnity50Ppu(k).normalizedPivot,
      })),
    })),
  };
}

export function resolveDocumentLayerIndex(
  doc: AsepriteDocument,
  spec: { layer?: number; layerName?: string },
  allowGroup = false
): number {
  const available = doc.layers.map((l, i) => `${i}:${l.name}`).join(", ") || "none";
  let resolvedIdx: number;

  if (spec.layerName !== undefined) {
    const exactIdx = doc.layers.findIndex((l) => l.name === spec.layerName);
    if (exactIdx >= 0) {
      resolvedIdx = exactIdx;
    } else {
      const lower = spec.layerName.toLowerCase();
      const ciMatches = doc.layers
        .map((l, i) => ({ l, i }))
        .filter(({ l }) => l.name.toLowerCase() === lower);
      if (ciMatches.length === 1) {
        resolvedIdx = ciMatches[0].i;
      } else {
        throw new Error(
          `Layer "${spec.layerName}" was not found in the current document (available layers: ${available}).`
        );
      }
    }
  } else if (spec.layer !== undefined) {
    if (spec.layer < 0 || spec.layer >= doc.layers.length) {
      throw new Error(
        `Layer index ${spec.layer} was not found in the current document (available layers: ${available}).`
      );
    }
    resolvedIdx = spec.layer;
  } else {
    const firstDrawable = doc.layers.findIndex((l) =>
      l.layerType !== undefined ? l.layerType === 0 : !l.isGroup
    );
    resolvedIdx = firstDrawable >= 0 ? firstDrawable : 0;
    if (resolvedIdx >= doc.layers.length) {
      throw new Error("The current document has no layers.");
    }
  }

  const targetLayer = doc.layers[resolvedIdx];
  const isGroup =
    targetLayer.layerType !== undefined ? targetLayer.layerType === 1 : Boolean(targetLayer.isGroup);
  if (isGroup && !allowGroup) {
    throw new Error(`Layer "${targetLayer.name}" is a group layer and cannot hold pixel cels.`);
  }
  return resolvedIdx;
}

export function resolveDocumentFrameIndex(
  doc: AsepriteDocument,
  spec: { frame?: number; tag?: string; tagFrameOffset?: number }
): number {
  if (doc.frames.length === 0) {
    throw new Error("The current document has no frames.");
  }
  if (spec.tag !== undefined) {
    const availableTags = doc.tags.map((t) => `${t.name}[${t.from}..${t.to}]`).join(", ") || "none";
    const foundTag =
      doc.tags.find((t) => t.name === spec.tag) ??
      doc.tags.find((t) => t.name.toLowerCase() === spec.tag!.toLowerCase());
    if (!foundTag) {
      throw new Error(
        `Frame tag "${spec.tag}" was not found in the current document (available tags: ${availableTags}).`
      );
    }
    const frameIdx = foundTag.from + (spec.tagFrameOffset ?? 0);
    if (frameIdx < foundTag.from || frameIdx > foundTag.to || frameIdx >= doc.frames.length) {
      throw new Error(
        `Frame offset ${spec.tagFrameOffset ?? 0} in tag "${foundTag.name}" (${foundTag.from}..${foundTag.to}) is out of bounds.`
      );
    }
    return frameIdx;
  }
  if (spec.frame !== undefined) {
    if (spec.frame < 0 || spec.frame >= doc.frames.length) {
      throw new Error(
        `Frame ${spec.frame} was not found in the current document (frame count: ${doc.frames.length}).`
      );
    }
    return spec.frame;
  }
  return 0;
}

function ensureFullCanvasCel(
  doc: AsepriteDocument,
  frameIdx: number,
  layerIdx: number
): AseCelSpec {
  const frame = doc.frames[frameIdx];
  const existingIdx = frame.cels.findIndex((c) => c.layerIndex === layerIdx);
  if (existingIdx >= 0) {
    const existing = frame.cels[existingIdx];
    if (
      existing.linkedFrame === undefined &&
      existing.x === 0 &&
      existing.y === 0 &&
      existing.width === doc.width &&
      existing.height === doc.height
    ) {
      return existing;
    }
    // Expand cropped or linked cel to full canvas coordinates before writing pixels
    const expanded = new Uint8Array(doc.width * doc.height * 4);
    for (let cy = 0; cy < existing.height; cy++) {
      const dy = existing.y + cy;
      if (dy < 0 || dy >= doc.height) continue;
      for (let cx = 0; cx < existing.width; cx++) {
        const dx = existing.x + cx;
        if (dx < 0 || dx >= doc.width) continue;
        const sOff = (cy * existing.width + cx) * 4;
        const dOff = (dy * doc.width + dx) * 4;
        expanded[dOff] = existing.rgba[sOff];
        expanded[dOff + 1] = existing.rgba[sOff + 1];
        expanded[dOff + 2] = existing.rgba[sOff + 2];
        expanded[dOff + 3] = existing.rgba[sOff + 3];
      }
    }
    const updated: AseCelSpec = {
      layerIndex: layerIdx,
      x: 0,
      y: 0,
      width: doc.width,
      height: doc.height,
      opacity: existing.opacity ?? 255,
      rgba: expanded,
    };
    frame.cels[existingIdx] = updated;
    return updated;
  }

  const created: AseCelSpec = {
    layerIndex: layerIdx,
    x: 0,
    y: 0,
    width: doc.width,
    height: doc.height,
    opacity: 255,
    rgba: new Uint8Array(doc.width * doc.height * 4),
  };
  frame.cels.push(created);
  return created;
}

function resolvePixelColor(
  doc: AsepriteDocument,
  px: { rgba: [number, number, number, number]; paletteIndex?: number },
  fallbackPaletteIndex?: number
): [number, number, number, number] {
  const palIdx = px.paletteIndex ?? fallbackPaletteIndex;
  if (palIdx !== undefined) {
    if (palIdx < 0 || palIdx >= doc.palette.length) {
      throw new Error(
        `Palette index ${palIdx} is out of bounds for document palette (0..${Math.max(0, doc.palette.length - 1)}).`
      );
    }
    if (doc.colorDepth === 8 && palIdx === doc.transparentPaletteIndex) {
      return [0, 0, 0, 0];
    }
    const c = doc.palette[palIdx];
    return [c.r, c.g, c.b, c.a];
  }
  return px.rgba;
}

export function applyStrokeToDocument(
  doc: AsepriteDocument,
  stroke: {
    frame?: number;
    tag?: string;
    tagFrameOffset?: number;
    layer?: number;
    layerName?: string;
    paletteIndex?: number;
    pixels: Array<{
      x: number;
      y: number;
      rgba: [number, number, number, number];
      paletteIndex?: number;
    }>;
  }
): { frameIndex: number; layerIndex: number; canonicalPixels: Array<{ x: number; y: number; rgba: [number, number, number, number] }> } {
  const layerIndex = resolveDocumentLayerIndex(doc, stroke, false);
  const frameIndex = resolveDocumentFrameIndex(doc, stroke);
  const cel = ensureFullCanvasCel(doc, frameIndex, layerIndex);
  const canonicalPixels: Array<{
    x: number;
    y: number;
    rgba: [number, number, number, number];
  }> = [];

  for (const px of stroke.pixels) {
    if (px.x < 0 || px.x >= doc.width || px.y < 0 || px.y >= doc.height) {
      throw new Error(
        `Pixel (${px.x}, ${px.y}) is outside canvas bounds (${doc.width}x${doc.height}).`
      );
    }
    const rgba = resolvePixelColor(doc, px, stroke.paletteIndex);
    const off = (px.y * cel.width + px.x) * 4;
    cel.rgba[off] = rgba[0];
    cel.rgba[off + 1] = rgba[1];
    cel.rgba[off + 2] = rgba[2];
    cel.rgba[off + 3] = rgba[3];
    canonicalPixels.push({ x: px.x, y: px.y, rgba });
  }

  return { frameIndex, layerIndex, canonicalPixels };
}

export function applyTypedBatchOperations(
  sourceDoc: AsepriteDocument,
  operations: Array<Record<string, unknown>>
): { doc: AsepriteDocument; activeFrame: number } {
  const doc = cloneAsepriteDocument(sourceDoc);
  let activeFrame = 0;

  for (const rawOp of operations) {
    const opType = String(rawOp.type);
    if (opType === "stroke") {
      const res = applyStrokeToDocument(
        doc,
        rawOp as Parameters<typeof applyStrokeToDocument>[1]
      );
      activeFrame = res.frameIndex;
    } else if (opType === "set_frame_duration") {
      const durationMs = Number(rawOp.durationMs);
      if (typeof rawOp.tag === "string" && rawOp.frame === undefined) {
        const foundTag =
          doc.tags.find((t) => t.name === rawOp.tag) ??
          doc.tags.find((t) => t.name.toLowerCase() === String(rawOp.tag).toLowerCase());
        if (!foundTag) {
          throw new Error(`Frame tag "${String(rawOp.tag)}" was not found in the current document.`);
        }
        for (let f = foundTag.from; f <= Math.min(foundTag.to, doc.frames.length - 1); f++) {
          doc.frames[f].durationMs = durationMs;
        }
        activeFrame = foundTag.from;
      } else {
        const fIdx = resolveDocumentFrameIndex(doc, {
          frame: typeof rawOp.frame === "number" ? rawOp.frame : undefined,
          tag: typeof rawOp.tag === "string" ? rawOp.tag : undefined,
        });
        doc.frames[fIdx].durationMs = durationMs;
        activeFrame = fIdx;
      }
    } else if (opType === "upsert_tag") {
      const name = String(rawOp.name);
      const from = Number(rawOp.from);
      const to = Number(rawOp.to);
      if (from < 0 || to < from || to >= doc.frames.length) {
        throw new Error(
          `Tag "${name}" range [${from}..${to}] is invalid for document with ${doc.frames.length} frame(s).`
        );
      }
      const loopDirection = (rawOp.loopDirection as AseLoopDirection | undefined) ?? "Forward";
      const color = rawOp.color as [number, number, number] | undefined;
      const existingIdx = doc.tags.findIndex(
        (t) => t.name === name || t.name.toLowerCase() === name.toLowerCase()
      );
      const nextTag: AseTagSpec = {
        name,
        from,
        to,
        loopDirection,
        ...(color ? { color } : existingIdx >= 0 && doc.tags[existingIdx].color ? { color: doc.tags[existingIdx].color } : {}),
      };
      if (existingIdx >= 0) {
        doc.tags[existingIdx] = nextTag;
      } else {
        doc.tags.push(nextTag);
      }
      activeFrame = from;
    } else if (opType === "add_frame") {
      const insertAt =
        typeof rawOp.afterFrame === "number"
          ? Math.min(doc.frames.length, Math.max(0, rawOp.afterFrame + 1))
          : doc.frames.length;
      const newFrame: AseFrameSpec = {
        durationMs: typeof rawOp.durationMs === "number" ? rawOp.durationMs : celDurationMs(insertAt),
        cels: doc.layers
          .map((l, idx) => ({ l, idx }))
          .filter(({ l }) => (l.layerType !== undefined ? l.layerType === 0 : !l.isGroup))
          .map(({ idx }) => ({
            layerIndex: idx,
            x: 0,
            y: 0,
            width: doc.width,
            height: doc.height,
            opacity: 255,
            rgba: new Uint8Array(doc.width * doc.height * 4),
          })),
      };
      doc.frames.splice(insertAt, 0, newFrame);
      activeFrame = insertAt;
    } else if (opType === "duplicate_frame") {
      const fromFrame = resolveDocumentFrameIndex(doc, { frame: Number(rawOp.fromFrame) });
      const srcFrame = doc.frames[fromFrame];
      const durationMs =
        typeof rawOp.durationMs === "number" ? rawOp.durationMs : srcFrame.durationMs;
      const insertAt =
        typeof rawOp.afterFrame === "number"
          ? Math.min(doc.frames.length, Math.max(0, rawOp.afterFrame + 1))
          : doc.frames.length;
      const clonedFrame: AseFrameSpec = {
        durationMs,
        cels: srcFrame.cels.map((c) => ({
          ...c,
          rgba: new Uint8Array(c.rgba),
        })),
      };
      doc.frames.splice(insertAt, 0, clonedFrame);
      activeFrame = insertAt;
    } else if (opType === "add_layer") {
      const name = String(rawOp.name);
      if (doc.layers.some((l) => l.name === name)) {
        throw new Error(`Layer "${name}" already exists in the current document.`);
      }
      const newLayerIdx = doc.layers.length;
      doc.layers.push({
        name,
        visible: rawOp.visible !== false,
        editable: true,
        isGroup: false,
        layerType: 0,
        flags: (rawOp.visible !== false ? 1 : 0) | 2,
        childLevel: 0,
        blendMode: 0,
        opacity: typeof rawOp.opacity === "number" ? rawOp.opacity : 255,
      });
      for (const frame of doc.frames) {
        frame.cels.push({
          layerIndex: newLayerIdx,
          x: 0,
          y: 0,
          width: doc.width,
          height: doc.height,
          opacity: 255,
          rgba: new Uint8Array(doc.width * doc.height * 4),
        });
      }
    } else if (opType === "remove_layer") {
      const removeIdx = resolveDocumentLayerIndex(
        doc,
        {
          layer: typeof rawOp.layer === "number" ? rawOp.layer : undefined,
          layerName: typeof rawOp.layerName === "string" ? rawOp.layerName : undefined,
        },
        true
      );
      if (doc.layers.length <= 1) {
        throw new Error("Cannot remove the last remaining layer of an Aseprite document.");
      }
      doc.layers.splice(removeIdx, 1);
      for (const frame of doc.frames) {
        frame.cels = frame.cels
          .filter((c) => c.layerIndex !== removeIdx)
          .map((c) => ({
            ...c,
            layerIndex: c.layerIndex > removeIdx ? c.layerIndex - 1 : c.layerIndex,
          }));
      }
    } else if (opType === "set_layer_visibility") {
      const targetIdx = resolveDocumentLayerIndex(
        doc,
        {
          layer: typeof rawOp.layer === "number" ? rawOp.layer : undefined,
          layerName: typeof rawOp.layerName === "string" ? rawOp.layerName : undefined,
        },
        true
      );
      doc.layers[targetIdx].visible = Boolean(rawOp.visible);
    } else {
      throw new Error(`Unsupported batch operation type: ${opType}`);
    }
  }

  return { doc, activeFrame };
}

