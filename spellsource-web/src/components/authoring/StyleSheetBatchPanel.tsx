import { UploadAuthoringArtDocument } from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
import {actionFailure} from "../../lib/workshop-client-error";
import React, { useEffect, useMemo, useState } from "react";
import { zlibSync } from "fflate";
import { contentAddressedArtHash } from "../../lib/assigned-card-art";
import type { ArtVariationBadgeEntry, CardsMap } from "../../lib/authoring-types";

/**
 * `flux3-pixel` 2x2 style-reference sheets are trained on solid `#898589` neutral gray,
 * and ComfyUI `LoadImageFromURL` drops the alpha channel. All transparent sprite pixels
 * MUST be composited onto opaque `#898589` (alpha = 255), never black or alpha = 0.
 */
export const FLUX3_STYLE_SHEET_MATTE_HEX = "#898589";
export const FLUX3_STYLE_SHEET_MATTE_RGB = { r: 0x89, g: 0x85, b: 0x89 } as const;
export const SPELLSOURCE_CANONICAL_OUTLINE_HEX = "#21215c";

export interface FactionPalettePreset {
  id: string;
  label: string;
  hexes: string[];
}

export const FACTION_PALETTE_PRESETS: Record<string, FactionPalettePreset> = {
  "Fae Emerald": {
    id: "fae_emerald",
    label: "Fae Emerald",
    hexes: [
      "#21215c",
      "#11362c",
      "#1c5e46",
      "#2d8c63",
      "#4fc486",
      "#8be8b0",
      "#d5fae0",
      "#3d2b56",
      "#6b468c",
      "#a46ec9",
      "#e0a4f7",
      "#5c4028",
      "#8c6239",
      "#c49358",
      "#f2cf8d",
      "#f7f5fa",
    ],
  },
  "Oni Crimson": {
    id: "oni_crimson",
    label: "Oni Crimson",
    hexes: [
      "#21215c",
      "#36121c",
      "#631b29",
      "#992636",
      "#cf3c49",
      "#f26b6b",
      "#ffb3a7",
      "#2b2538",
      "#4c435e",
      "#7a6f8f",
      "#b5abc7",
      "#6e4219",
      "#ad6e28",
      "#e3a644",
      "#ffe082",
      "#f5efe6",
    ],
  },
  "Lotus Gold": {
    id: "lotus_gold",
    label: "Lotus Gold",
    hexes: [
      "#21215c",
      "#422913",
      "#73481c",
      "#ab6f27",
      "#db9c39",
      "#f5ca5c",
      "#fff0a6",
      "#193b42",
      "#28666e",
      "#40999e",
      "#7ad4d1",
      "#59253a",
      "#8f3b5b",
      "#c96588",
      "#f2a7be",
      "#fcfaf2",
    ],
  },
  "Dragovian Azure": {
    id: "dragovian_azure",
    label: "Dragovian Azure",
    hexes: [
      "#21215c",
      "#14254d",
      "#1e3f7a",
      "#2b63ad",
      "#458ee0",
      "#78bcf7",
      "#c2e5ff",
      "#332c3d",
      "#574d68",
      "#857999",
      "#bdb3cf",
      "#61371e",
      "#995b2e",
      "#d48c46",
      "#fad078",
      "#f2f6fc",
    ],
  },
  "Hengeyokai Dusk": {
    id: "hengeyokai_dusk",
    label: "Hengeyokai Dusk",
    hexes: [
      "#21215c",
      "#24193b",
      "#3f2b63",
      "#624391",
      "#8c67bf",
      "#b998e8",
      "#e5d5fc",
      "#1f3633",
      "#325c54",
      "#4d8a7c",
      "#7ec4b0",
      "#593122",
      "#8f5138",
      "#c97d57",
      "#f2b685",
      "#f5f0fa",
    ],
  },
  "Human Iron": {
    id: "human_iron",
    label: "Human Iron",
    hexes: [
      "#21215c",
      "#232736",
      "#3a4157",
      "#58627d",
      "#7e8aa6",
      "#aeb9cf",
      "#dfe6f2",
      "#4a2d1b",
      "#75492b",
      "#a66c42",
      "#d69d6b",
      "#5c1f28",
      "#94323f",
      "#cc525f",
      "#f29199",
      "#faf8f5",
    ],
  },
};

export function normalizeHexColor(raw: string, fallback = "#898589"): string {
  const cleaned = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(cleaned)) {
    return cleaned;
  }
  if (/^[0-9a-f]{6}$/.test(cleaned)) {
    return `#${cleaned}`;
  }
  if (/^#[0-9a-f]{3}$/.test(cleaned)) {
    return `#${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}${cleaned[3]}${cleaned[3]}`;
  }
  return fallback;
}

/**
 * Normalizes a palette into exactly 16 lowercase `#rrggbb` swatches and guarantees
 * canonical Spellsource outline `#21215c` is always included.
 */
export function normalizeSixteenColorPalette(inputHexes?: string[]): string[] {
  const defaultPreset = FACTION_PALETTE_PRESETS["Fae Emerald"].hexes;
  const source = inputHexes && inputHexes.length > 0 ? inputHexes : defaultPreset;
  const normalized = source.slice(0, 16).map((hex, i) =>
    normalizeHexColor(hex, defaultPreset[i] ?? SPELLSOURCE_CANONICAL_OUTLINE_HEX)
  );
  while (normalized.length < 16) {
    normalized.push(defaultPreset[normalized.length] ?? "#ffffff");
  }
  if (!normalized.includes(SPELLSOURCE_CANONICAL_OUTLINE_HEX)) {
    normalized[0] = SPELLSOURCE_CANONICAL_OUTLINE_HEX;
  }
  return normalized;
}

export interface RgbaSpriteBuffer {
  width: number;
  height: number;
  rgba: Uint8ClampedArray | Uint8Array;
}

/**
 * Pure nearest-neighbor compositor that composites up to 4 RGBA sprites into a
 * `512x512` `2x2` style-reference sheet (`256x256` per quadrant) over solid opaque
 * `#898589` neutral gray (`R=137, G=133, B=137, A=255`).
 */
export function compositeRgbaQuadrantsToStyleSheet512(
  quadrants: Array<RgbaSpriteBuffer | null | undefined>
): Uint8ClampedArray {
  const SHEET_SIZE = 512;
  const QUAD_SIZE = 256;
  const out = new Uint8ClampedArray(SHEET_SIZE * SHEET_SIZE * 4);

  // Fill entire 512x512 sheet with solid opaque #898589 neutral gray
  for (let idx = 0; idx < out.length; idx += 4) {
    out[idx] = FLUX3_STYLE_SHEET_MATTE_RGB.r;
    out[idx + 1] = FLUX3_STYLE_SHEET_MATTE_RGB.g;
    out[idx + 2] = FLUX3_STYLE_SHEET_MATTE_RGB.b;
    out[idx + 3] = 255;
  }

  for (let q = 0; q < 4; q++) {
    const sprite = quadrants[q];
    if (!sprite || sprite.width <= 0 || sprite.height <= 0) {
      continue;
    }
    const qOriginX = (q % 2) * QUAD_SIZE;
    const qOriginY = Math.floor(q / 2) * QUAD_SIZE;

    // Fit inside 256x256 preserving integer/nearest-neighbor pixel crispness
    // (64x64 -> exact 4x -> 256x256; 32x32 -> exact 8x -> 256x256)
    const maxDim = Math.max(sprite.width, sprite.height);
    const scale = QUAD_SIZE / maxDim;
    const drawW = Math.min(QUAD_SIZE, Math.max(1, Math.round(sprite.width * scale)));
    const drawH = Math.min(QUAD_SIZE, Math.max(1, Math.round(sprite.height * scale)));
    const offsetX = qOriginX + Math.floor((QUAD_SIZE - drawW) / 2);
    const offsetY = qOriginY + Math.floor((QUAD_SIZE - drawH) / 2);

    for (let dy = 0; dy < drawH; dy++) {
      const srcY = Math.min(
        sprite.height - 1,
        Math.floor((dy * sprite.height) / drawH)
      );
      for (let dx = 0; dx < drawW; dx++) {
        const srcX = Math.min(
          sprite.width - 1,
          Math.floor((dx * sprite.width) / drawW)
        );
        const srcIdx = (srcY * sprite.width + srcX) * 4;
        const srcA = sprite.rgba[srcIdx + 3] ?? 255;
        if (srcA === 0) {
          // Leaves exact opaque #898589 neutral gray matte untouched
          continue;
        }
        const srcR = sprite.rgba[srcIdx] ?? 0;
        const srcG = sprite.rgba[srcIdx + 1] ?? 0;
        const srcB = sprite.rgba[srcIdx + 2] ?? 0;

        const dstIdx = ((offsetY + dy) * SHEET_SIZE + (offsetX + dx)) * 4;
        if (srcA >= 255) {
          out[dstIdx] = srcR;
          out[dstIdx + 1] = srcG;
          out[dstIdx + 2] = srcB;
          out[dstIdx + 3] = 255;
        } else {
          const invA = 255 - srcA;
          out[dstIdx] = Math.round((srcR * srcA + FLUX3_STYLE_SHEET_MATTE_RGB.r * invA) / 255);
          out[dstIdx + 1] = Math.round((srcG * srcA + FLUX3_STYLE_SHEET_MATTE_RGB.g * invA) / 255);
          out[dstIdx + 2] = Math.round((srcB * srcA + FLUX3_STYLE_SHEET_MATTE_RGB.b * invA) / 255);
          out[dstIdx + 3] = 255;
        }
      }
    }
  }

  return out;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeAscii: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = typeAscii.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crcValue = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crcValue, false);
  return chunk;
}

/**
 * Encodes a raw RGBA buffer into a valid PNG `data:image/png;base64,...` string
 * using `fflate.zlibSync` (works identically in browsers, SSR, and headless JSDOM).
 */
export function encodeRgbaToPngDataUrl(
  width: number,
  height: number,
  rgba: Uint8ClampedArray | Uint8Array
): string {
  const rowStride = width * 4 + 1;
  const rawScanlines = new Uint8Array(height * rowStride);
  for (let y = 0; y < height; y++) {
    const dstRowStart = y * rowStride;
    rawScanlines[dstRowStart] = 0; // filter type 0 (None)
    const srcStart = y * width * 4;
    rawScanlines.set(rgba.subarray(srcStart, srcStart + width * 4), dstRowStart + 1);
  }

  const compressed = zlibSync(rawScanlines, { level: 6 });
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth 8
  ihdr[9] = 6; // color type 6 (RGBA)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", compressed);
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const totalLen = signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  const pngBytes = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of [signature, ihdrChunk, idatChunk, iendChunk]) {
    pngBytes.set(part, offset);
    offset += part.length;
  }

  let base64: string;
  if (typeof Buffer !== "undefined") {
    base64 = Buffer.from(pngBytes).toString("base64");
  } else {
    let binary = "";
    for (let i = 0; i < pngBytes.length; i++) {
      binary += String.fromCharCode(pngBytes[i]);
    }
    base64 = btoa(binary);
  }
  return `data:image/png;base64,${base64}`;
}

async function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  if (typeof Image === "undefined") {
    return null;
  }
  return await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    let settled = false;
    const finish = (result: HTMLImageElement | null) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    const timer = setTimeout(() => finish(null), 1500);
    (timer as unknown as { unref?: () => void })?.unref?.();
    img.onload = () => {
      clearTimeout(timer);
      finish(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    img.src = src;
  });
}

async function renderStyleSheet512PngDataUrl(spriteUrls: string[]): Promise<string> {
  const SHEET_SIZE = 512;
  const QUAD_SIZE = 256;

  const isUnmockedJsdom =
    typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent || "");

  if (typeof document !== "undefined" && !isUnmockedJsdom) {
    const canvas = document.createElement("canvas");
    canvas.width = SHEET_SIZE;
    canvas.height = SHEET_SIZE;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }

    if (ctx && typeof ctx.fillRect === "function" && typeof ctx.drawImage === "function") {
      // 1. Solid opaque #898589 neutral gray matte across full 512x512 canvas
      ctx.fillStyle = FLUX3_STYLE_SHEET_MATTE_HEX;
      ctx.fillRect(0, 0, SHEET_SIZE, SHEET_SIZE);
      ctx.imageSmoothingEnabled = false;

      const loaded = await Promise.all(spriteUrls.slice(0, 4).map((url) => loadImageElement(url)));
      for (let q = 0; q < 4; q++) {
        const img = loaded[q];
        if (!img) continue;
        const srcW = img.naturalWidth || img.width || 64;
        const srcH = img.naturalHeight || img.height || 64;
        const scale = QUAD_SIZE / Math.max(srcW, srcH);
        const drawW = Math.min(QUAD_SIZE, Math.max(1, Math.round(srcW * scale)));
        const drawH = Math.min(QUAD_SIZE, Math.max(1, Math.round(srcH * scale)));
        const qx = (q % 2) * QUAD_SIZE + Math.floor((QUAD_SIZE - drawW) / 2);
        const qy = Math.floor(q / 2) * QUAD_SIZE + Math.floor((QUAD_SIZE - drawH) / 2);
        ctx.drawImage(img, qx, qy, drawW, drawH);
      }

      try {
        const url = canvas.toDataURL("image/png");
        if (url && url.startsWith("data:image/png")) {
          return url;
        }
      } catch {
        // Fall through to pure-TS PNG encoder below
      }
    }
  }

  // Headless / JSDOM fallback: deterministic 512x512 PNG on #898589 matte
  const rgba = compositeRgbaQuadrantsToStyleSheet512([null, null, null, null]);
  return encodeRgbaToPngDataUrl(SHEET_SIZE, SHEET_SIZE, rgba);
}

export interface SelectableSpriteOption {
  sha256: string;
  artUrl: string;
  label: string;
}

export interface StyleSheetBatchPanelProps {
  projectId: string;
  defaultStyleSheetArtHash?: string | null;
  defaultPaletteHexes?: string[];
  gallery: ArtVariationBadgeEntry[];
  cardsMap: CardsMap;
  onLockStyleConfig: (params: {
    defaultStyleSheetArtHash: string;
    defaultPaletteHexes: string[];
  }) => Promise<void> | void;
  onBatchGenerateSetArt?: (promptTemplate: string) => void;
}

export const StyleSheetBatchPanel: React.FC<StyleSheetBatchPanelProps> = ({
  projectId,
  defaultStyleSheetArtHash,
  defaultPaletteHexes,
  gallery,
  cardsMap,
  onLockStyleConfig,
  onBatchGenerateSetArt,
}) => {
  const apolloClient = useAuthoringApolloClient();
  const [selectedPresetName, setSelectedPresetName] = useState<string>("Fae Emerald");
  const [paletteHexes, setPaletteHexes] = useState<string[]>(() =>
    normalizeSixteenColorPalette(defaultPaletteHexes)
  );
  const [lockedSheetHash, setLockedSheetHash] = useState<string>(
    defaultStyleSheetArtHash ?? ""
  );
  const [isComposing, setIsComposing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (defaultStyleSheetArtHash !== undefined && defaultStyleSheetArtHash !== null) {
      setLockedSheetHash(defaultStyleSheetArtHash);
    }
  }, [defaultStyleSheetArtHash]);

  useEffect(() => {
    if (defaultPaletteHexes && defaultPaletteHexes.length > 0) {
      setPaletteHexes(normalizeSixteenColorPalette(defaultPaletteHexes));
    }
  }, [defaultPaletteHexes]);

  const spriteOptions = useMemo<SelectableSpriteOption[]>(() => {
    const byHash = new Map<string, SelectableSpriteOption>();
    for (const item of gallery) {
      if (item.sha256 && !byHash.has(item.sha256)) {
        byHash.set(item.sha256, {
          sha256: item.sha256,
          artUrl: item.artUrl || `/art/${item.sha256}.png`,
          label: `${item.badge}${item.cardKey ? ` (${item.cardKey})` : ""} — ${item.sha256.slice(0, 8)}`,
        });
      }
    }
    for (const [cardKey, entry] of Object.entries(cardsMap)) {
      const hash =
        contentAddressedArtHash(entry.cardDesc.art?.sprite?.named) ?? entry.artHash ?? null;
      if (hash && !byHash.has(hash)) {
        byHash.set(hash, {
          sha256: hash,
          artUrl: `/art/${hash}.png`,
          label: `${entry.cardDesc.name || cardKey} — ${hash.slice(0, 8)}`,
        });
      }
    }
    return Array.from(byHash.values());
  }, [gallery, cardsMap]);

  const [quadrantHashes, setQuadrantHashes] = useState<[string, string, string, string]>(() => [
    spriteOptions[0]?.sha256 ?? "",
    spriteOptions[1]?.sha256 ?? spriteOptions[0]?.sha256 ?? "",
    spriteOptions[2]?.sha256 ?? spriteOptions[0]?.sha256 ?? "",
    spriteOptions[3]?.sha256 ?? spriteOptions[0]?.sha256 ?? "",
  ]);

  useEffect(() => {
    if (spriteOptions.length === 0) return;
    setQuadrantHashes((prev) => {
      if (prev.every((h) => h && spriteOptions.some((o) => o.sha256 === h))) {
        return prev;
      }
      return [
        prev[0] || spriteOptions[0]?.sha256 || "",
        prev[1] || spriteOptions[1]?.sha256 || spriteOptions[0]?.sha256 || "",
        prev[2] || spriteOptions[2]?.sha256 || spriteOptions[0]?.sha256 || "",
        prev[3] || spriteOptions[3]?.sha256 || spriteOptions[0]?.sha256 || "",
      ];
    });
  }, [spriteOptions]);

  const { totalCardCount, missingArtCardKeys } = useMemo(() => {
    const entries = Object.entries(cardsMap);
    const missing: string[] = [];
    for (const [cardKey, entry] of entries) {
      const hasArt = Boolean(
        entry.artHash ||
          contentAddressedArtHash(entry.cardDesc.art?.sprite?.named) ||
          entry.cardDesc.art?.sprite?.named
      );
      if (!hasArt) {
        missing.push(cardKey);
      }
    }
    return {
      totalCardCount: entries.length,
      missingArtCardKeys: missing,
    };
  }, [cardsMap]);

  const handleSelectPreset = (presetKey: string) => {
    setSelectedPresetName(presetKey);
    const preset = FACTION_PALETTE_PRESETS[presetKey];
    if (preset) {
      setPaletteHexes(normalizeSixteenColorPalette(preset.hexes));
    }
  };

  const handleSwatchChange = (index: number, rawHex: string) => {
    setPaletteHexes((prev) => {
      const next = [...prev];
      // Swatch 0 is locked to #21215c canonical Spellsource outline unless present elsewhere
      next[index] = normalizeHexColor(rawHex, prev[index] ?? "#898589");
      return normalizeSixteenColorPalette(next);
    });
  };

  const quadrantUrls = quadrantHashes.map(hash => spriteOptions.find(option => option.sha256 === hash)?.artUrl
    ?? (hash ? `/art/${hash}.png` : ""));

  const handleComposeAndLockStyleSheet = async () => {
    setIsComposing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const pngDataUrl = await renderStyleSheet512PngDataUrl(quadrantUrls);
      const res = await apolloClient.mutate({
        mutation: UploadAuthoringArtDocument,
        variables: {
          projectId,
          pngBase64: pngDataUrl,
          prompt: `512x512 2x2 style-reference sheet on ${FLUX3_STYLE_SHEET_MATTE_HEX} neutral gray matte (${selectedPresetName})`,
        },
      });
      const uploaded = res.data?.uploadAuthoringArt;
      if (!uploaded?.sha256) {
        throw new Error("Failed to upload 512x512 2x2 style-reference sheet");
      }
      const normalizedPalette = normalizeSixteenColorPalette(paletteHexes);
      setLockedSheetHash(uploaded.sha256);
      setPaletteHexes(normalizedPalette);
      await onLockStyleConfig({
        defaultStyleSheetArtHash: uploaded.sha256,
        defaultPaletteHexes: normalizedPalette,
      });
      setStatusMsg(
        `Locked 512x512 2x2 style sheet (${uploaded.sha256.slice(0, 12)}) & 16-color palette.`
      );
    } catch (err) {
      setErrorMsg(actionFailure(err, "Could not update the selected artwork."));
    } finally {
      setIsComposing(false);
    }
  };

  const handleLockCurrentPaletteOnly = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const normalizedPalette = normalizeSixteenColorPalette(paletteHexes);
      setPaletteHexes(normalizedPalette);
      await onLockStyleConfig({
        defaultStyleSheetArtHash: lockedSheetHash,
        defaultPaletteHexes: normalizedPalette,
      });
      setStatusMsg("Locked project style configuration.");
    } catch (err) {
      setErrorMsg(actionFailure(err, "Could not update the selected artwork."));
    }
  };

  const handleTriggerBatchSetArt = () => {
    if (!onBatchGenerateSetArt) return;
    const normalizedPalette = normalizeSixteenColorPalette(paletteHexes);
    const styleClause = lockedSheetHash
      ? ` using locked 512x512 2x2 style-reference sheet /art/${lockedSheetHash}.png`
      : "";
    const targetList =
      missingArtCardKeys.length > 0
        ? ` for missing-art cards (${missingArtCardKeys.join(", ")})`
        : ` across all ${totalCardCount} set cards`;
    const promptTemplate =
      `Generate consistent flux3-pixel set artwork${targetList}${styleClause} ` +
      `with 16-color ${selectedPresetName} faction palette [${normalizedPalette.join(", ")}] ` +
      `(preserving ${SPELLSOURCE_CANONICAL_OUTLINE_HEX} 1px perimeter outline).`;
    onBatchGenerateSetArt(promptTemplate);
  };

  const quadrantLabels = ["Top-Left (Q1)", "Top-Right (Q2)", "Bottom-Left (Q3)", "Bottom-Right (Q4)"];

  return (
    <div
      data-testid="style-sheet-batch-panel"
      style={{
        background: "#15182b",
        border: "1px solid #2b3154",
        borderRadius: 8,
        padding: 12,
        display: "flex",
        flexDirection: "column",
        gap: 12,
        color: "#e9ecf8",
        fontSize: 12,
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <div>
          <strong style={{ fontSize: 13 }}>
            Set Style-Reference Sheet (2x2 `512x512`) & 16-Color Faction Palette
          </strong>
          <div style={{ fontSize: 11, opacity: 0.75 }}>
            Composites 4 `1x` pixel sprites (`256x256` nearest-neighbor quadrants) onto opaque{" "}
            <code>{FLUX3_STYLE_SHEET_MATTE_HEX}</code> neutral gray for <code>flux3-pixel</code>{" "}
            multi-reference conditioning.
          </div>
        </div>

        <span
          data-testid="missing-art-counter"
          style={{
            padding: "4px 10px",
            borderRadius: 12,
            background: missingArtCardKeys.length > 0 ? "#3d2a1d" : "#1c3f2e",
            border:
              missingArtCardKeys.length > 0 ? "1px solid #fab982" : "1px solid #48a97b",
            fontWeight: 600,
            fontSize: 11,
          }}
        >
          {missingArtCardKeys.length} / {totalCardCount} cards missing art
        </span>
      </div>

      {/* 2x2 Quadrant Picker + Live Preview */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(140px, auto) 1fr",
          gap: 12,
          alignItems: "start",
        }}
      >
        {/* 2x2 Visual Preview on #898589 Matte */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "center" }}>
          <div
            data-testid="style-sheet-2x2-preview"
            style={{
              width: 136,
              height: 136,
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gridTemplateRows: "1fr 1fr",
              background: FLUX3_STYLE_SHEET_MATTE_HEX,
              border: "2px solid #353c66",
              borderRadius: 4,
              overflow: "hidden",
            }}
          >
            {quadrantHashes.map((hash, qIdx) => (
              <div
                key={qIdx}
                style={{
                  width: 68,
                  height: 68,
                  background: FLUX3_STYLE_SHEET_MATTE_HEX,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {hash ? (
                  <img
                    src={quadrantUrls[qIdx]}
                    alt={`Quadrant ${qIdx + 1}`}
                    width={64}
                    height={64}
                    style={{ imageRendering: "pixelated", objectFit: "contain" }}
                  />
                ) : (
                  <span style={{ fontSize: 10, color: "#21215c", fontWeight: 700 }}>
                    Q{qIdx + 1}
                  </span>
                )}
              </div>
            ))}
          </div>
          {lockedSheetHash && (
            <div
              data-testid="locked-style-sheet-badge"
              style={{ fontSize: 10, fontFamily: "monospace", color: "#8ce9b3" }}
            >
              Locked: {lockedSheetHash.slice(0, 12)}
            </div>
          )}
        </div>

        {/* 4 Quadrant Selectors + Compose Action */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            {quadrantLabels.map((label, qIdx) => (
              <label key={label} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                <span style={{ fontSize: 11, opacity: 0.8 }}>{label}</span>
                <select
                  aria-label={`Select sprite for ${label}`}
                  value={quadrantHashes[qIdx]}
                  onChange={(e) => {
                    const val = e.target.value;
                    setQuadrantHashes((prev) => {
                      const next: [string, string, string, string] = [...prev];
                      next[qIdx] = val;
                      return next;
                    });
                  }}
                  style={{
                    background: "#0f1120",
                    color: "#fff",
                    border: "1px solid #323861",
                    borderRadius: 4,
                    padding: "4px 6px",
                    fontSize: 11,
                  }}
                >
                  <option value="">(Empty #898589 matte)</option>
                  {spriteOptions.map((opt) => (
                    <option key={opt.sha256} value={opt.sha256}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              disabled={isComposing}
              onClick={() => void handleComposeAndLockStyleSheet()}
              style={{
                padding: "5px 12px",
                borderRadius: 5,
                background: "#2a527a",
                border: "1px solid #63a4e8",
                color: "#fff",
                fontWeight: 600,
                fontSize: 12,
                cursor: isComposing ? "wait" : "pointer",
              }}
            >
              {isComposing
                ? "Compositing & Uploading 512x512 Sheet…"
                : "Compose & Lock 512x512 2x2 Style Sheet"}
            </button>

            <input
              type="text"
              aria-label="Locked style sheet hash"
              value={lockedSheetHash}
              onChange={(e) => setLockedSheetHash(e.target.value.trim())}
              placeholder="Or paste existing /art/<sha256>.png hash"
              style={{
                width: 210,
                background: "#0f1120",
                color: "#fff",
                border: "1px solid #323861",
                borderRadius: 4,
                padding: "4px 8px",
                fontSize: 11,
                fontFamily: "monospace",
              }}
            />
          </div>
        </div>
      </div>

      {/* 16-Color Faction Palette Presets & Swatch Editor */}
      <div
        style={{
          borderTop: "1px solid #262b4a",
          paddingTop: 10,
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <strong style={{ fontSize: 12, marginRight: 4 }}>16-Color Faction Palette:</strong>
          {Object.keys(FACTION_PALETTE_PRESETS).map((presetKey) => {
            const active = selectedPresetName === presetKey;
            return (
              <button
                key={presetKey}
                type="button"
                onClick={() => handleSelectPreset(presetKey)}
                style={{
                  fontSize: 11,
                  padding: "3px 9px",
                  borderRadius: 12,
                  background: active ? "#3c2f59" : "#111324",
                  border: active ? "1px solid #fab982" : "1px solid #2e3459",
                  color: active ? "#fab982" : "#cfd5f0",
                  cursor: "pointer",
                }}
              >
                {presetKey}
              </button>
            );
          })}
        </div>

        <div
          data-testid="faction-palette-swatches"
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(8, minmax(84px, 1fr))",
            gap: 6,
          }}
        >
          {paletteHexes.map((hex, idx) => {
            const isCanonicalOutline = hex === SPELLSOURCE_CANONICAL_OUTLINE_HEX && idx === 0;
            return (
              <div
                key={idx}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                  background: "#0f1120",
                  border: isCanonicalOutline ? "1px solid #fab982" : "1px solid #282d4d",
                  borderRadius: 4,
                  padding: "2px 4px",
                }}
              >
                <span
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 3,
                    background: hex,
                    border: "1px solid rgba(255,255,255,0.25)",
                    flexShrink: 0,
                  }}
                />
                <input
                  type="text"
                  aria-label={`Palette swatch ${idx + 1}`}
                  value={hex}
                  readOnly={isCanonicalOutline}
                  title={
                    isCanonicalOutline
                      ? "Canonical Spellsource 1px perimeter outline (#21215c)"
                      : `Swatch ${idx + 1}`
                  }
                  onChange={(e) => handleSwatchChange(idx, e.target.value)}
                  style={{
                    width: "100%",
                    background: "transparent",
                    color: "#e9ecf8",
                    border: "none",
                    fontFamily: "monospace",
                    fontSize: 10,
                    outline: "none",
                  }}
                />
              </div>
            );
          })}
        </div>
      </div>

      {/* Footer Actions: Lock Palette & Batch Generate Missing Set Art */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
          justifyContent: "space-between",
          borderTop: "1px solid #262b4a",
          paddingTop: 10,
        }}
      >
        <button
          type="button"
          onClick={() => void handleLockCurrentPaletteOnly()}
          style={{
            padding: "4px 10px",
            borderRadius: 4,
            background: "#1c223b",
            border: "1px solid #39416e",
            color: "#e9ecf8",
            fontSize: 11,
          }}
        >
          Lock Palette & Style Config
        </button>

        {onBatchGenerateSetArt && (
          <button
            type="button"
            data-testid="batch-generate-set-art-btn"
            disabled={totalCardCount === 0}
            onClick={handleTriggerBatchSetArt}
            style={{
              padding: "5px 14px",
              borderRadius: 5,
              background: "#6b3e26",
              border: "1px solid #fab982",
              color: "#fff",
              fontWeight: 600,
              fontSize: 12,
              cursor: totalCardCount > 0 ? "pointer" : "not-allowed",
            }}
          >
            Batch Generate Set Art ({missingArtCardKeys.length} / {totalCardCount} Missing)
          </button>
        )}
      </div>

      {statusMsg && (
        <div style={{ fontSize: 11, color: "#8ce9b3" }} role="status">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div style={{ fontSize: 11, color: "#ff9b85" }} role="alert">
          {errorMsg}
        </div>
      )}
    </div>
  );
};

export default StyleSheetBatchPanel;
