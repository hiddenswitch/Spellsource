import { celDurationMs } from "../../lib/vfx-time";
import { context, propagation, SpanKind } from "@opentelemetry/api";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  type AseFrameSpec,
  type AseLayerSpec,
  type AsepriteDocument,
  computeAutoDimetricFootPivot,
  DEFAULT_SPELLSOURCE_PALETTE,
  readAsepriteDocument,
  setDocumentFootPivot,
  writeAsepriteDocument,
} from "../../lib/aseprite-codec";
import { getServerConfig } from "../config";
import { ENDUSER_ID_ATTR, runWithChildSpan } from "../telemetry/tracing";
import {
  type PublicBespritedWidgetSession,
  sealBespritedWidgetGrant,
} from "./besprited-widget-grants";
import {
  type KubernetesAuthoringSandboxClient,
  sandboxOwnerHash,
} from "./k8s-sandbox-client";

export const BESPRITED_SANDBOX_MCP_TOOLS = [
  "besprited_open",
  "besprited_create",
  "besprited_import_layer",
  "besprited_connect_widget",
  "besprited_status",
  "besprited_list_layers",
  "besprited_capture",
  "besprited_capture_region",
  "besprited_probe_pixels",
  "besprited_audit_outlines",
  "besprited_inspect_fills",
  "besprited_validate_groups",
  "besprited_review_notes",
  "besprited_snapshot",
  "besprited_compare",
  "besprited_preview_patch",
  "besprited_paint",
  "besprited_lua",
  "besprited_structure",
  "besprited_set_layer_visibility",
  "besprited_copy_region",
  "besprited_undo",
  "besprited_redo",
  "besprited_save",
] as const;

export type BespritedSandboxMcpToolName = (typeof BESPRITED_SANDBOX_MCP_TOOLS)[number];

const BESPRITED_SANDBOX_TOOL_SET = new Set<string>(BESPRITED_SANDBOX_MCP_TOOLS);

export function isBespritedSandboxMcpTool(op: string): op is BespritedSandboxMcpToolName {
  return BESPRITED_SANDBOX_TOOL_SET.has(op);
}

export type BespritedLayerPreset = "derek_yu" | "single";

export interface BuildAsepriteFromPngOptions {
  layerPreset?: BespritedLayerPreset;
  gridCols?: number;
  gridRows?: number;
  frameDurationMs?: number;
  tagName?: string;
}

function createPresetLayers(preset: BespritedLayerPreset, hasBaseImage: boolean): AseLayerSpec[] {
  if (preset === "single") {
    return [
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
    ];
  }
  return [
    {
      name: hasBaseImage ? "Generated base" : "Sketch",
      visible: true,
      editable: true,
      isGroup: false,
      layerType: 0,
      flags: 3,
      childLevel: 0,
      blendMode: 0,
      opacity: 255,
    },
    {
      name: "Fill",
      visible: true,
      editable: true,
      isGroup: false,
      layerType: 0,
      flags: 3,
      childLevel: 0,
      blendMode: 0,
      opacity: 255,
    },
    {
      name: "Shading",
      visible: true,
      editable: true,
      isGroup: false,
      layerType: 0,
      flags: 3,
      childLevel: 0,
      blendMode: 0,
      opacity: 255,
    },
    {
      name: "Outline",
      visible: true,
      editable: true,
      isGroup: false,
      layerType: 0,
      flags: 3,
      childLevel: 0,
      blendMode: 0,
      opacity: 255,
    },
    {
      name: "Interior outlines",
      visible: true,
      editable: true,
      isGroup: false,
      layerType: 0,
      flags: 3,
      childLevel: 0,
      blendMode: 0,
      opacity: 255,
    },
    {
      name: "Notes",
      visible: false,
      editable: true,
      isGroup: false,
      layerType: 0,
      flags: 2,
      childLevel: 0,
      blendMode: 0,
      opacity: 255,
    },
  ];
}

export interface BespritedImportLayerLuaOptions {
  layerName: string;
  mode?: "replace_layer" | "new_layer" | "overlay";
  x?: number;
  y?: number;
  targetWidth?: number;
  targetHeight?: number;
  fit?: "auto" | "native" | "contain" | "stretch";
  visible?: boolean;
  opacity?: number;
}

/**
 * Besprited's `besprited_lua` enforces a strict cap on `params` size and rejects
 * larger payloads with "Invalid Lua source or params". Above this threshold,
 * `besprited_import_layer` mutates the `.aseprite` document directly via
 * `applyImportLayerToAsepriteDocument` and reloads it in Besprited.
 */
export const BESPRITED_LUA_MAX_PARAM_BYTES = 24_000;

async function decodeResizedImportPng(
  pngBytes: Buffer,
  options: BespritedImportLayerLuaOptions
): Promise<{ width: number; height: number; data: Buffer }> {
  const meta = await sharp(pngBytes, { limitInputPixels: 16_777_216 }).metadata();
  const srcW = meta.width ?? 0;
  const srcH = meta.height ?? 0;
  if (!srcW || !srcH) {
    throw new Error("Could not decode PNG dimensions for besprited_import_layer.");
  }

  let pipeline = sharp(pngBytes, { limitInputPixels: 16_777_216 });
  const fit = options.fit ?? "auto";
  const tw = options.targetWidth && options.targetWidth > 0 ? Math.trunc(options.targetWidth) : srcW;
  const th = options.targetHeight && options.targetHeight > 0 ? Math.trunc(options.targetHeight) : srcH;

  if (fit === "stretch" && (srcW !== tw || srcH !== th)) {
    pipeline = pipeline.resize({ width: tw, height: th, kernel: sharp.kernel.nearest });
  } else if ((fit === "auto" || fit === "contain") && (srcW > tw || srcH > th)) {
    const exactIntegerDownscale =
      srcW % tw === 0 && srcH % th === 0 && srcW / tw === srcH / th;
    pipeline = pipeline.resize({
      width: tw,
      height: th,
      fit: "inside",
      kernel: exactIntegerDownscale ? sharp.kernel.nearest : sharp.kernel.lanczos3,
    });
  }

  const decoded = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: decoded.info.width, height: decoded.info.height, data: decoded.data };
}

/**
 * Directly imports PNG bytes into an `.aseprite` document in-process (supporting
 * arbitrary canvas sizes such as 512x288 backgrounds without hitting Besprited's
 * Lua `params` size cap).
 */
export async function applyImportLayerToAsepriteDocument(
  asepriteBytes: Buffer,
  pngBytes: Buffer,
  options: BespritedImportLayerLuaOptions & { frame?: number }
): Promise<{
  asepriteBytes: Buffer;
  width: number;
  height: number;
  layerName: string;
  layerIndex: number;
}> {
  const doc = readAsepriteDocument(asepriteBytes);
  const { width: w, height: h, data } = await decodeResizedImportPng(pngBytes, options);
  const mode = options.mode ?? "replace_layer";
  const ox = Math.trunc(options.x ?? 0);
  const oy = Math.trunc(options.y ?? 0);
  const frameIdx = Math.max(0, Math.min(Math.max(0, doc.frames.length - 1), Math.trunc(options.frame ?? 0)));
  const opacity =
    typeof options.opacity === "number"
      ? Math.max(0, Math.min(255, Math.trunc(options.opacity)))
      : 255;
  const visible = options.visible !== false;

  let layerIndex = -1;
  if (mode !== "new_layer") {
    layerIndex = doc.layers.findIndex((l) => !l.isGroup && l.name === options.layerName);
  }
  if (layerIndex < 0) {
    layerIndex = doc.layers.length;
    doc.layers.push({
      name: options.layerName,
      visible,
      editable: true,
      isGroup: false,
      layerType: 0,
      childLevel: 0,
      blendMode: 0,
      opacity,
    });
  } else {
    doc.layers[layerIndex].visible = visible;
    if (typeof options.opacity === "number") {
      doc.layers[layerIndex].opacity = opacity;
    }
  }

  if (doc.frames.length === 0) {
    doc.frames.push({ durationMs: celDurationMs(doc.frames.length), cels: [] });
  }
  const frame = doc.frames[frameIdx];
  const existingCelIdx = frame.cels.findIndex((c) => c.layerIndex === layerIndex);
  const importedRgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

  if (mode === "overlay" && existingCelIdx >= 0) {
    const existing = frame.cels[existingCelIdx];
    const canvas = new Uint8Array(doc.width * doc.height * 4);
    for (let y = 0; y < existing.height; y++) {
      const dy = existing.y + y;
      if (dy < 0 || dy >= doc.height) continue;
      for (let x = 0; x < existing.width; x++) {
        const dx = existing.x + x;
        if (dx < 0 || dx >= doc.width) continue;
        const srcOff = (y * existing.width + x) * 4;
        const dstOff = (dy * doc.width + dx) * 4;
        canvas[dstOff] = existing.rgba[srcOff];
        canvas[dstOff + 1] = existing.rgba[srcOff + 1];
        canvas[dstOff + 2] = existing.rgba[srcOff + 2];
        canvas[dstOff + 3] = existing.rgba[srcOff + 3];
      }
    }
    for (let y = 0; y < h; y++) {
      const dy = oy + y;
      if (dy < 0 || dy >= doc.height) continue;
      for (let x = 0; x < w; x++) {
        const dx = ox + x;
        if (dx < 0 || dx >= doc.width) continue;
        const srcOff = (y * w + x) * 4;
        const sa = importedRgba[srcOff + 3] / 255;
        if (sa <= 0) continue;
        const dstOff = (dy * doc.width + dx) * 4;
        const da = canvas[dstOff + 3] / 255;
        const outA = sa + da * (1 - sa);
        if (outA <= 0) continue;
        canvas[dstOff] = Math.round((importedRgba[srcOff] * sa + canvas[dstOff] * da * (1 - sa)) / outA);
        canvas[dstOff + 1] = Math.round((importedRgba[srcOff + 1] * sa + canvas[dstOff + 1] * da * (1 - sa)) / outA);
        canvas[dstOff + 2] = Math.round((importedRgba[srcOff + 2] * sa + canvas[dstOff + 2] * da * (1 - sa)) / outA);
        canvas[dstOff + 3] = Math.round(outA * 255);
      }
    }
    frame.cels[existingCelIdx] = {
      layerIndex,
      x: 0,
      y: 0,
      width: doc.width,
      height: doc.height,
      opacity: 255,
      rgba: canvas,
    };
  } else {
    const newCel = {
      layerIndex,
      x: ox,
      y: oy,
      width: w,
      height: h,
      opacity: 255,
      rgba: new Uint8Array(importedRgba),
    };
    if (existingCelIdx >= 0) {
      frame.cels[existingCelIdx] = newCel;
    } else {
      frame.cels.push(newCel);
    }
  }

  return {
    asepriteBytes: Buffer.from(writeAsepriteDocument(doc)),
    width: w,
    height: h,
    layerName: options.layerName,
    layerIndex,
  };
}

export async function buildBespritedImportLayerLuaPayload(
  pngBytes: Buffer,
  options: BespritedImportLayerLuaOptions
): Promise<{
  source: string;
  params: Record<string, string>;
  width: number;
  height: number;
  colorCount: number;
}> {
  const { width: w, height: h, data } = await decodeResizedImportPng(pngBytes, options);

  const paletteMap = new Map<string, number>();
  const paletteHex: string[] = [];
  const rleChunks: string[] = [];
  let prevIdx = -1;
  let runLen = 0;

  const flushRun = () => {
    if (runLen > 0) {
      rleChunks.push(`${runLen}:${prevIdx}`);
      runLen = 0;
    }
  };

  for (let i = 0; i < w * h; i++) {
    const off = i * 4;
    const a = data[off + 3];
    let idx = 0;
    if (a > 0) {
      const hex =
        data[off].toString(16).padStart(2, "0") +
        data[off + 1].toString(16).padStart(2, "0") +
        data[off + 2].toString(16).padStart(2, "0") +
        a.toString(16).padStart(2, "0");
      const existing = paletteMap.get(hex);
      if (existing !== undefined) {
        idx = existing;
      } else {
        idx = paletteHex.length + 1;
        paletteMap.set(hex, idx);
        paletteHex.push(hex);
      }
    }
    if (idx === prevIdx) {
      runLen += 1;
    } else {
      flushRun();
      prevIdx = idx;
      runLen = 1;
    }
  }
  flushRun();

  const source = [
    "local s = app.activeSprite",
    "local p = app.params",
    "local frameIdx = (app.activeFrame and app.activeFrame.frameNumber) or 1",
    "local targetName = p.layerName",
    "local mode = p.mode",
    "local ox = tonumber(p.x) or 0",
    "local oy = tonumber(p.y) or 0",
    "local w = tonumber(p.w)",
    "local h = tonumber(p.h)",
    "local layer",
    "if mode ~= 'new_layer' then",
    "  local function findLayer(layers)",
    "    for _, l in ipairs(layers) do",
    "      if l.isGroup then",
    "        local found = findLayer(l.layers)",
    "        if found then return found end",
    "      elseif l.name == targetName then",
    "        return l",
    "      end",
    "    end",
    "    return nil",
    "  end",
    "  layer = findLayer(s.layers)",
    "end",
    "if not layer then",
    "  layer = s:newLayer()",
    "  layer.name = targetName",
    "end",
    "if p.visible == 'false' then layer.isVisible = false elseif p.visible == 'true' then layer.isVisible = true end",
    "if p.opacity ~= '' then layer.opacity = math.max(0, math.min(255, math.floor(tonumber(p.opacity) or 255))) end",
    "local pal = {}",
    "local palIdx = 0",
    "for hex in p.palette:gmatch('[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]') do",
    "  palIdx = palIdx + 1",
    "  pal[palIdx] = app.pixelColor.rgba(tonumber(hex:sub(1,2),16), tonumber(hex:sub(3,4),16), tonumber(hex:sub(5,6),16), tonumber(hex:sub(7,8),16))",
    "end",
    "local img",
    "local posX, posY = ox, oy",
    "if mode == 'overlay' then",
    "  local existing = layer:cel(frameIdx)",
    "  img = Image(s.width, s.height, ColorMode.RGB)",
    "  if existing and existing.image then img:drawImage(existing.image, existing.position) end",
    "  posX, posY = 0, 0",
    "else",
    "  img = Image(w, h, ColorMode.RGB)",
    "end",
    "local i = 0",
    "local written = 0",
    "for cntStr, idxStr in p.rle:gmatch('(%d+):(%d+)') do",
    "  local cnt = tonumber(cntStr)",
    "  local cIdx = tonumber(idxStr)",
    "  if cIdx > 0 then",
    "    local px = pal[cIdx]",
    "    for _ = 1, cnt do",
    "      local pxX = (i % w) + (mode == 'overlay' and ox or 0)",
    "      local pxY = math.floor(i / w) + (mode == 'overlay' and oy or 0)",
    "      if pxX >= 0 and pxY >= 0 and pxX < img.width and pxY < img.height then",
    "        img:drawPixel(pxX, pxY, px)",
    "        written = written + 1",
    "      end",
    "      i = i + 1",
    "    end",
    "  else",
    "    i = i + cnt",
    "  end",
    "end",
    "s:newCel(layer, frameIdx, img, Point(posX, posY))",
    "print('imported ' .. written .. ' pixels (' .. w .. 'x' .. h .. ') into layer ' .. layer.name)",
  ].join("\n");

  return {
    source,
    params: {
      layerName: options.layerName,
      mode: options.mode ?? "replace_layer",
      x: String(Math.trunc(options.x ?? 0)),
      y: String(Math.trunc(options.y ?? 0)),
      w: String(w),
      h: String(h),
      visible: options.visible === false ? "false" : "true",
      opacity:
        typeof options.opacity === "number"
          ? String(Math.max(0, Math.min(255, Math.trunc(options.opacity))))
          : "",
      palette: paletteHex.join(""),
      rle: rleChunks.join(","),
    },
    width: w,
    height: h,
    colorCount: paletteHex.length,
  };
}

/**
 * Zero-token-burn server-side PNG -> `.aseprite` 1.3 converter.
 * Supports single sprites as well as multi-frame animation sheets (`gridCols` x `gridRows`)
 * and automatically sets up Derek Yu refinement layers + 50-PPU dimetric foot pivot slice.
 */
export async function buildAsepriteFromPngBytes(
  pngBytes: Buffer,
  options: BuildAsepriteFromPngOptions = {}
): Promise<{
  asepriteBytes: Buffer;
  width: number;
  height: number;
  frameCount: number;
  layerNames: string[];
}> {
  const decoded = await sharp(pngBytes, { limitInputPixels: 16_777_216 })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const sheetW = decoded.info.width;
  const sheetH = decoded.info.height;
  if (!sheetW || !sheetH) {
    throw new Error("Could not decode PNG dimensions for Besprited import.");
  }

  const cols = Math.max(1, Math.min(64, Math.trunc(options.gridCols ?? 1)));
  const rows = Math.max(1, Math.min(64, Math.trunc(options.gridRows ?? 1)));
  if (sheetW % cols !== 0 || sheetH % rows !== 0) {
    throw new Error(
      `Sprite sheet (${sheetW}x${sheetH}) is not evenly divisible by grid ${cols}x${rows}.`
    );
  }

  const cellW = sheetW / cols;
  const cellH = sheetH / rows;
  const durationMs = options.frameDurationMs == null ? undefined : Math.max(20, Math.min(5_000, Math.trunc(options.frameDurationMs)));
  const preset = options.layerPreset ?? "derek_yu";
  const layers = createPresetLayers(preset, true);

  const frames: AseFrameSpec[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const baseRgba = new Uint8Array(cellW * cellH * 4);
      for (let y = 0; y < cellH; y++) {
        const srcRowOffset = ((r * cellH + y) * sheetW + c * cellW) * 4;
        const dstRowOffset = y * cellW * 4;
        baseRgba.set(
          decoded.data.subarray(srcRowOffset, srcRowOffset + cellW * 4),
          dstRowOffset
        );
      }
      frames.push({
        durationMs: durationMs ?? celDurationMs(frames.length),
        cels: layers.map((_, layerIndex) => ({
          layerIndex,
          x: 0,
          y: 0,
          width: cellW,
          height: cellH,
          opacity: 255,
          rgba: layerIndex === 0 ? baseRgba : new Uint8Array(cellW * cellH * 4),
        })),
      });
    }
  }

  const pivotInfo = computeAutoDimetricFootPivot(frames[0].cels[0].rgba, cellW, cellH);
  let doc: AsepriteDocument = {
    width: cellW,
    height: cellH,
    colorDepth: 32,
    transparentPaletteIndex: 0,
    pixelsPerUnit: 50,
    palette: [...DEFAULT_SPELLSOURCE_PALETTE],
    layers,
    frames,
    tags:
      frames.length > 1
        ? [
            {
              name: options.tagName?.trim() || "idle",
              from: 0,
              to: frames.length - 1,
              loopDirection: "Forward",
              color: [0x5e, 0x73, 0xb8],
            },
          ]
        : [],
    slices: [],
  };
  doc = setDocumentFootPivot(doc, pivotInfo.pivotX, pivotInfo.pivotY);

  return {
    asepriteBytes: Buffer.from(writeAsepriteDocument(doc)),
    width: cellW,
    height: cellH,
    frameCount: frames.length,
    layerNames: layers.map((l) => l.name),
  };
}

export function buildBlankLayeredAsepriteBytes(options: {
  width: number;
  height: number;
  frames?: number;
  frameDurationMs?: number;
  layerPreset?: BespritedLayerPreset;
}): {
  asepriteBytes: Buffer;
  width: number;
  height: number;
  frameCount: number;
  layerNames: string[];
} {
  const width = Math.max(1, Math.min(1024, Math.trunc(options.width)));
  const height = Math.max(1, Math.min(1024, Math.trunc(options.height)));
  const frameCount = Math.max(1, Math.min(64, Math.trunc(options.frames ?? 1)));
  const durationMs = options.frameDurationMs == null ? undefined : Math.max(20, Math.min(5_000, Math.trunc(options.frameDurationMs)));
  const layers = createPresetLayers(options.layerPreset ?? "derek_yu", false);
  const frames: AseFrameSpec[] = Array.from({ length: frameCount }, (_, index) => ({
    durationMs: durationMs ?? celDurationMs(index),
    cels: layers.map((_, layerIndex) => ({
      layerIndex,
      x: 0,
      y: 0,
      width,
      height,
      opacity: 255,
      rgba: new Uint8Array(width * height * 4),
    })),
  }));

  let doc: AsepriteDocument = {
    width,
    height,
    colorDepth: 32,
    transparentPaletteIndex: 0,
    pixelsPerUnit: 50,
    palette: [...DEFAULT_SPELLSOURCE_PALETTE],
    layers,
    frames,
    tags:
      frameCount > 1
        ? [
            {
              name: "anim",
              from: 0,
              to: frameCount - 1,
              loopDirection: "Forward",
              color: [0x5e, 0x73, 0xb8],
            },
          ]
        : [],
    slices: [],
  };
  doc = setDocumentFootPivot(doc, Math.floor(width / 2), Math.floor(height * 0.85));

  return {
    asepriteBytes: Buffer.from(writeAsepriteDocument(doc)),
    width,
    height,
    frameCount,
    layerNames: layers.map((l) => l.name),
  };
}

export function sanitizeSandboxAsepriteFilename(rawName: string): string {
  const base = path.posix.basename(rawName.trim().replace(/\\/g, "/"));
  const withoutExt = base.replace(/\.(?:aseprite|ase|png|webp|jpe?g|gif)$/i, "");
  const cleanStem =
    withoutExt
      .normalize("NFKC")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "sprite";
  return `${cleanStem}.aseprite`;
}

export function toSandboxWorkspaceAsepritePath(filenameOrPath: string): {
  artifactName: string;
  workspacePath: string;
} {
  const artifactName = sanitizeSandboxAsepriteFilename(filenameOrPath);
  return {
    artifactName,
    workspacePath: `/workspace/artifacts/${artifactName}`,
  };
}

export interface McpContentItem {
  type: "text" | "image" | string;
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface BespritedOtelSpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  flags?: number;
  name: string;
  kind?: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes?: Array<{
    key: string;
    value: { stringValue?: string; intValue?: string };
  }>;
  status?: { code?: number };
}

export interface SandboxBespritedMcpCallResult {
  content: McpContentItem[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: {
    otelSpans?: BespritedOtelSpanRecord[];
  };
}

export async function relaySandboxBespritedOtelSpans(
  otelSpans: BespritedOtelSpanRecord[] | undefined,
  options?: {
    endpointOverride?: string | null;
    fetchImpl?: typeof fetch;
  }
): Promise<number> {
  if (!Array.isArray(otelSpans) || otelSpans.length === 0) {
    return 0;
  }
  const cfg = getServerConfig();
  const endpoint =
    options?.endpointOverride !== undefined
      ? options.endpointOverride
      : cfg.isTestRuntime
      ? undefined
      : cfg.authoring.telemetry.otlpTracesEndpoint;
  if (!endpoint) {
    return 0;
  }
  const fetchFn = options?.fetchImpl ?? fetch;
  const body = JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: "service.name", value: { stringValue: "besprited-mcp" } }],
        },
        scopeSpans: [
          {
            scope: { name: "besprited" },
            spans: otelSpans.slice(0, 256),
          },
        ],
      },
    ],
  });
  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(2_500),
    });
    await res.body?.cancel();
    return res.ok ? otelSpans.length : 0;
  } catch {
    return 0;
  }
}

interface LocalBespritedSessionEntry {
  workspaceRoot: string;
  artifactsDir: string;
  handleRequest: (req: {
    jsonrpc: "2.0";
    id: number;
    method: string;
    params?: Record<string, unknown>;
  }) => Promise<{
    result?: unknown;
    error?: { code: number; message: string };
  }>;
  close: () => Promise<void>;
}

const localSessions = new Map<string, Promise<LocalBespritedSessionEntry>>();

function findLocalBespritedRuntimePaths(): {
  bespritedRoot?: string;
  bespritedDir: string;
  workerBinary?: string;
} {
  const candidates = [
    process.env.BESPRITED_ROOT,
    "/opt/besprited/runtime",
    path.join(os.homedir(), ".cache", "besprited", "runtime"),
    "/home/administrator/Documents/worktrees-besprited/.r74/v060/amd64/runtime",
    "/home/administrator/Documents/worktrees-besprited/Besprited",
    "/home/administrator/Documents/worktrees-besprited/besprited-mcp/.local-runtime",
  ].filter((v): v is string => Boolean(v));

  let bespritedRoot: string | undefined;
  for (const cand of candidates) {
    if (
      fs.existsSync(path.join(cand, "server", "documents.py")) &&
      fs.existsSync(path.join(cand, "server", "lua_runner.py"))
    ) {
      bespritedRoot = cand;
      break;
    }
  }

  const workerCandidates = [
    process.env.BESPRITED_WORKER,
    bespritedRoot ? path.join(bespritedRoot, "bin", "besprited-document-server") : undefined,
    "/opt/besprited/runtime/bin/besprited-document-server",
    path.join(os.homedir(), ".cache", "besprited", "runtime", "bin", "besprited-document-server"),
    "/home/administrator/Documents/worktrees-besprited/.r74/v050/native/bin/besprited-document-server",
    "/home/administrator/Documents/worktrees-besprited/.r74/v060/amd64/runtime/bin/besprited-document-server",
    "/home/administrator/Documents/worktrees-besprited/.r74/v060/linux/bin/besprited-document-server",
    "/home/administrator/Documents/worktrees-besprited/Besprited/build-native/bin/besprited-document-server",
  ].filter((v): v is string => Boolean(v));
  const workerBinary = workerCandidates.find((p) => {
    try {
      const real = fs.realpathSync(p);
      if (!fs.existsSync(real)) return false;
      if (process.platform === "linux") {
        const ldd = spawnSync("ldd", [real], { encoding: "utf8", timeout: 2000 });
        if (ldd.status === 0 && typeof ldd.stdout === "string" && ldd.stdout.includes("not found")) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  });

  const webCandidates = [
    process.env.BESPRITED_DIR,
    path.resolve(process.cwd(), "public/static/besprited"),
    path.resolve(process.cwd(), "spellsource-web/public/static/besprited"),
    "/opt/besprited/runtime/web",
  ].filter((v): v is string => Boolean(v));
  const bespritedDir =
    webCandidates.find((d) => fs.existsSync(path.join(d, "besprited.html"))) ??
    path.resolve(process.cwd(), "public/static/besprited");

  return { bespritedRoot, bespritedDir, workerBinary };
}

export function hasLocalBespritedWorkerBinary(): boolean {
  const paths = findLocalBespritedRuntimePaths();
  return Boolean(paths.workerBinary && paths.bespritedRoot);
}

async function getOrCreateLocalBespritedSession(
  userSub: string,
  projectId: string
): Promise<LocalBespritedSessionEntry> {
  const key = `${sandboxOwnerHash(userSub)}:${projectId}`;
  let existing = localSessions.get(key);
  if (!existing) {
    existing = (async () => {
      const baseDir = path.join(
        os.tmpdir(),
        "spellsource-local-besprited",
        sandboxOwnerHash(userSub),
        projectId.replace(/[^a-zA-Z0-9_-]/g, "-")
      );
      const artifactsDir = path.join(baseDir, "artifacts");
      const stateDir = path.join(baseDir, "state");
      fs.mkdirSync(artifactsDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      fs.chmodSync(stateDir, 0o700);

      const runtimePaths = findLocalBespritedRuntimePaths();
      if (!runtimePaths.workerBinary) {
        throw new Error(
          "Local Besprited document worker binary (besprited-document-server) is not installed; run in Kubernetes sandbox or set BESPRITED_WORKER."
        );
      }

      const nodeReq = createRequire(path.join(process.cwd(), "package.json"));
      const mcpEntryDir = path.dirname(nodeReq.resolve("@hiddenswitch/besprited-mcp"));
      const { localBackend } = nodeReq(path.join(mcpEntryDir, "local.js")) as {
        localBackend: (web?: string) => {
          close?: () => Promise<void>;
          executeOperation: (action: unknown) => Promise<unknown>;
        };
      };
      const { BespritedMcpServer } = await import("@hiddenswitch/besprited-mcp/mcp");

      process.env.BESPRITED_OTEL_INLINE = "1";
      process.env.BESPRITED_CONTROL = path.join(stateDir, "isolated-no-gateway.sock");
      if (runtimePaths.bespritedRoot) process.env.BESPRITED_ROOT = runtimePaths.bespritedRoot;
      process.env.BESPRITED_WORKER = fs.realpathSync(runtimePaths.workerBinary);
      process.env.BESPRITED_STATE_DIR = stateDir;
      const backend = localBackend(runtimePaths.bespritedDir);

      const mcpServer = new BespritedMcpServer({
        backend: backend as ConstructorParameters<typeof BespritedMcpServer>[0]["backend"],
      });
      await mcpServer.handlePayload({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "spellsource-workshop-local", version: "1.0.0" },
        },
      });
      return {
        workspaceRoot: artifactsDir,
        artifactsDir,
        handleRequest: (req) => mcpServer.handlePayload(req) as Promise<{
          result?: unknown;
          error?: { code: number; message: string };
        }>,
        close: async () => {
          await backend.close?.();
        },
      };
    })();
    localSessions.set(key, existing);
    existing.catch(() => localSessions.delete(key));
  }
  return existing;
}

export async function closeAllLocalBespritedSessions(): Promise<void> {
  const entries = [...localSessions.values()];
  localSessions.clear();
  for (const p of entries) {
    try {
      const entry = await p;
      await entry.close();
    } catch {
      // ignore cleanup error
    }
  }
}

export function buildActiveW3cTraceMeta(): Record<string, unknown> {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return {
    ...(carrier.traceparent ? { traceparent: carrier.traceparent } : {}),
    ...(carrier.tracestate ? { tracestate: carrier.tracestate } : {}),
    ...(carrier.baggage ? { baggage: carrier.baggage } : {}),
    returnOtelSpans: true,
  };
}

export async function callSandboxBespritedMcp(params: {
  userSub: string;
  projectId: string;
  sandboxClient: KubernetesAuthoringSandboxClient;
  toolName: BespritedSandboxMcpToolName;
  toolArguments: Record<string, unknown>;
  workspaceFilePath?: string;
  seedAsepriteBytes?: Buffer;
  overwriteSeed?: boolean;
  otlpRelayOptions?: {
    endpointOverride?: string | null;
    fetchImpl?: typeof fetch;
  };
}): Promise<{
  mcpResult: SandboxBespritedMcpCallResult;
  relayedOtelSpanCount: number;
  isKubernetesSandbox: boolean;
}> {
  return runWithChildSpan(
    "sandbox.besprited.mcp",
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [ENDUSER_ID_ATTR]: params.userSub,
        "spellsource.project_id": params.projectId,
        "besprited.mcp.tool": params.toolName,
        ...(params.workspaceFilePath ? { "besprited.file_path": params.workspaceFilePath } : {}),
      },
    },
    async (span) => {
      const traceMeta = buildActiveW3cTraceMeta();
      const isK8s =
        typeof params.sandboxClient.isKubernetesMode === "function" &&
        params.sandboxClient.isKubernetesMode();
      span.setAttribute("sandbox.backend", isK8s ? "kubernetes-agent-sandbox" : "local-besprited");

      let mcpResult: SandboxBespritedMcpCallResult;

      if (isK8s) {
        const podReply = await params.sandboxClient.callInPodBespritedMcp({
          toolName: params.toolName,
          arguments: params.toolArguments,
          _meta: traceMeta,
          ...(params.workspaceFilePath ? { filePath: params.workspaceFilePath } : {}),
          ...(params.seedAsepriteBytes
            ? {
                seedAsepriteBase64: params.seedAsepriteBytes.toString("base64"),
                overwriteSeed: Boolean(params.overwriteSeed),
              }
            : {}),
        });
        mcpResult = (podReply.result ?? podReply) as SandboxBespritedMcpCallResult;
      } else {
        const session = await getOrCreateLocalBespritedSession(params.userSub, params.projectId);
        const mappedArgs = { ...params.toolArguments };
        if (typeof mappedArgs.filePath === "string") {
          const artifactName = sanitizeSandboxAsepriteFilename(mappedArgs.filePath);
          const localPath = path.join(session.artifactsDir, artifactName);
          mappedArgs.filePath = localPath;
          if (params.seedAsepriteBytes && (params.overwriteSeed || !fs.existsSync(localPath))) {
            fs.writeFileSync(localPath, params.seedAsepriteBytes);
          }
        } else if (params.workspaceFilePath && params.seedAsepriteBytes) {
          const artifactName = sanitizeSandboxAsepriteFilename(params.workspaceFilePath);
          const localPath = path.join(session.artifactsDir, artifactName);
          if (params.overwriteSeed || !fs.existsSync(localPath)) {
            fs.writeFileSync(localPath, params.seedAsepriteBytes);
          }
        }

        const rpcReply = await session.handleRequest({
          jsonrpc: "2.0",
          id: Date.now(),
          method: "tools/call",
          params: {
            name: params.toolName,
            arguments: mappedArgs,
            _meta: traceMeta,
          },
        });
        if (rpcReply.error) {
          throw new Error(rpcReply.error.message || `Besprited MCP ${params.toolName} failed`);
        }
        mcpResult = rpcReply.result as SandboxBespritedMcpCallResult;
      }

      const otelSpans = mcpResult?._meta?.otelSpans;
      if (Array.isArray(otelSpans) && otelSpans.length > 0) {
        span.setAttribute("besprited.child_span_count", otelSpans.length);
        span.setAttribute(
          "besprited.child_span_names",
          otelSpans.map((s) => s.name).slice(0, 16)
        );
      }

      const relayedOtelSpanCount = await relaySandboxBespritedOtelSpans(
        otelSpans,
        params.otlpRelayOptions
      );

      if (mcpResult?.isError) {
        const errText =
          mcpResult.content?.find((c) => c.type === "text" && c.text)?.text ??
          `Besprited MCP tool ${params.toolName} reported an error.`;
        throw new Error(errText);
      }

      return {
        mcpResult,
        relayedOtelSpanCount,
        isKubernetesSandbox: isK8s,
      };
    }
  );
}

export async function readSandboxAsepriteBytes(params: {
  userSub: string;
  accessToken?: string;
  projectId: string;
  sandboxClient: KubernetesAuthoringSandboxClient;
  workspaceFilePath: string;
}): Promise<Buffer> {
  const { artifactName } = toSandboxWorkspaceAsepritePath(params.workspaceFilePath);
  const isK8s =
    typeof params.sandboxClient.isKubernetesMode === "function" &&
    params.sandboxClient.isKubernetesMode();

  if (!isK8s) {
    const localPath = path.join(
      os.tmpdir(),
      "spellsource-local-besprited",
      sandboxOwnerHash(params.userSub),
      params.projectId.replace(/[^a-zA-Z0-9_-]/g, "-"),
      "artifacts",
      artifactName
    );
    if (fs.existsSync(localPath)) {
      return fs.readFileSync(localPath);
    }
  }

  if (params.accessToken) {
    try {
      const { userUploadStore } = await import("./user-files");
      const store = userUploadStore(params.userSub, params.accessToken);
      try {
        const { bytes } = await store.getArtifact(artifactName);
        // Verify valid Aseprite header
        readAsepriteDocument(bytes);
        return bytes;
      } finally {
        store.close();
      }
    } catch {
      // Fall back to reading directly from sandbox pod if S3 CSI writeback hasn't flushed yet
    }
  }

  if (isK8s) {
    const reply = await params.sandboxClient.callInPodBespritedMcp({
      readAsepriteFilePath: `/workspace/artifacts/${artifactName}`,
    });
    if (typeof reply.asepriteBase64 === "string" && reply.asepriteBase64.length > 0) {
      return Buffer.from(reply.asepriteBase64, "base64");
    }
  }

  throw new Error(`Sandbox Besprited document ${artifactName} is unavailable.`);
}

export async function connectAndSealSandboxBespritedWidget(params: {
  userSub: string;
  projectId: string;
  cardKey?: string;
  readOnly?: boolean;
  preferredWidgetSessionId?: string;
  sandboxClient: KubernetesAuthoringSandboxClient;
  otlpRelayOptions?: {
    endpointOverride?: string | null;
    fetchImpl?: typeof fetch;
  };
}): Promise<{
  widget: PublicBespritedWidgetSession;
  relayedOtelSpanCount: number;
}> {
  const { mcpResult, relayedOtelSpanCount, isKubernetesSandbox } = await callSandboxBespritedMcp({
    userSub: params.userSub,
    projectId: params.projectId,
    sandboxClient: params.sandboxClient,
    toolName: "besprited_connect_widget",
    toolArguments: { readOnly: Boolean(params.readOnly) },
    otlpRelayOptions: params.otlpRelayOptions,
  });

  const grantPayload =
    mcpResult.structuredContent ??
    (() => {
      const txt = mcpResult.content?.find((c) => c.type === "text" && c.text)?.text;
      return txt ? (JSON.parse(txt) as Record<string, unknown>) : undefined;
    })();

  if (
    !grantPayload ||
    typeof grantPayload.backend !== "string" ||
    typeof grantPayload.document !== "string" ||
    typeof grantPayload.token !== "string"
  ) {
    throw new Error("Besprited backend did not return a valid widget connection grant.");
  }

  const stableWidgetSessionId =
    params.preferredWidgetSessionId ??
    `bwg_${createHash("sha256")
      .update(`${params.userSub}:${params.projectId}:${grantPayload.document}`)
      .digest("hex")
      .slice(0, 32)}`;

  const widget = await sealBespritedWidgetGrant({
    userSub: params.userSub,
    projectId: params.projectId,
    backendOrigin: grantPayload.backend,
    wsPath: "/documents",
    document: grantPayload.document,
    token: grantPayload.token,
    name: typeof grantPayload.name === "string" ? grantPayload.name : "sprite.aseprite",
    filePath:
      typeof grantPayload.filePath === "string"
        ? grantPayload.filePath
        : "/workspace/artifacts/sprite.aseprite",
    cardKey: params.cardKey,
    readOnly: Boolean(grantPayload.readOnly),
    isKubernetesSandbox,
    preferredWidgetSessionId: stableWidgetSessionId,
  });

  return { widget, relayedOtelSpanCount };
}
