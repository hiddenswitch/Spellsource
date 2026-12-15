import {
  BESPRITED_BUNDLE_FILES,
  BESPRITED_RELEASE_SHA256,
  BESPRITED_RELEASE_VERSION,
} from "@hiddenswitch/besprited-mcp/operations";
import { z } from "zod";
import { DEFAULT_SPELLSOURCE_PALETTE } from "./aseprite-codec";

export {
  BESPRITED_BUNDLE_FILES,
  BESPRITED_RELEASE_SHA256,
  BESPRITED_RELEASE_VERSION,
};

const component = z.number().int().min(0).max(255);
const index = z.number().int().min(0).max(65535);
const paletteIdxSchema = z.number().int().min(0).max(255);
const undoSteps = z.number().int().min(1).max(32);
const durationMsSchema = z.number().int().min(1).max(65535);
const layerNameSchema = z.string().trim().min(1).max(128);
const tagNameSchema = z.string().trim().min(1).max(128);

export const rgbaTupleSchema = z.tuple([component, component, component, component]);
export type RgbaTuple = z.infer<typeof rgbaTupleSchema>;

export const paintPixelSchema = z.object({
  x: index,
  y: index,
  rgba: rgbaTupleSchema,
  paletteIndex: paletteIdxSchema.optional(),
});
export type PaintPixel = z.infer<typeof paintPixelSchema>;

export const coordinatePointSchema = z.object({
  x: index,
  y: index,
});
export type CoordinatePoint = z.infer<typeof coordinatePointSchema>;

const loopDirectionSchema = z.enum([
  "Forward",
  "Reverse",
  "PingPong",
  "PingPongReverse",
]);

export const batchSubOperationSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stroke"),
    frame: index.optional(),
    tag: tagNameSchema.optional(),
    tagFrameOffset: index.optional(),
    layer: index.optional(),
    layerName: layerNameSchema.optional(),
    paletteIndex: paletteIdxSchema.optional(),
    rgba: rgbaTupleSchema.optional(),
    pixels: z.array(paintPixelSchema).min(1).max(4096).optional(),
    path: z.array(coordinatePointSchema).min(2).max(512).optional(),
  }),
  z.object({
    type: z.literal("set_frame_duration"),
    frame: index.optional(),
    tag: tagNameSchema.optional(),
    durationMs: durationMsSchema,
  }),
  z.object({
    type: z.literal("upsert_tag"),
    name: tagNameSchema,
    from: index,
    to: index,
    loopDirection: loopDirectionSchema.default("Forward"),
    color: z.tuple([component, component, component]).optional(),
  }),
  z.object({
    type: z.literal("add_frame"),
    afterFrame: index.optional(),
    durationMs: durationMsSchema.default(100),
  }),
  z.object({
    type: z.literal("duplicate_frame"),
    fromFrame: index,
    afterFrame: index.optional(),
    durationMs: durationMsSchema.optional(),
  }),
  z.object({
    type: z.literal("add_layer"),
    name: layerNameSchema,
    visible: z.boolean().default(true),
    opacity: component.default(255),
  }),
  z.object({
    type: z.literal("remove_layer"),
    layer: index.optional(),
    layerName: layerNameSchema.optional(),
  }),
  z.object({
    type: z.literal("set_layer_visibility"),
    layer: index.optional(),
    layerName: layerNameSchema.optional(),
    visible: z.boolean(),
  }),
]);
export type BespritedBatchSubOperation = z.infer<typeof batchSubOperationSchema>;

export const editorActions = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("inspect"),
  }),
  z.object({
    action: z.literal("capture"),
    target: z.enum(["viewport", "cel", "sheet"]).optional(),
    frame: index.optional(),
    tag: tagNameSchema.optional(),
    layer: index.optional(),
    layerName: layerNameSchema.optional(),
  }),
  z.object({
    action: z.literal("paint"),
    frame: index.optional(),
    tag: tagNameSchema.optional(),
    tagFrameOffset: index.optional(),
    layer: index.optional(),
    layerName: layerNameSchema.optional(),
    paletteIndex: paletteIdxSchema.optional(),
    pixels: z.array(paintPixelSchema).min(1).max(4096),
  }),
  z.object({
    action: z.literal("edit_batch"),
    operations: z.array(batchSubOperationSchema).min(1).max(64),
  }),
  z.object({
    action: z.literal("undo"),
    steps: undoSteps.default(1),
  }),
  z.object({
    action: z.literal("redo"),
    steps: undoSteps.default(1),
  }),
  z.object({
    action: z.literal("save"),
  }),
]);

export type EditorAction = z.infer<typeof editorActions>;
export type EditorCommand = EditorAction & { id: string; operationId?: string };
export type BespritedSaveKind = "save" | "save-copy";

export interface BespritedDocumentInspection {
  width: number;
  height: number;
  colorDepth: 32 | 16 | 8;
  pixelsPerUnit: number;
  transparentPaletteIndex: number;
  layers: Array<{
    index: number;
    name: string;
    visible: boolean;
    editable: boolean;
    isGroup: boolean;
    childLevel: number;
    opacity: number;
  }>;
  frames: Array<{
    index: number;
    durationMs: number;
    celLayerIndices: number[];
  }>;
  tags: Array<{
    name: string;
    from: number;
    to: number;
    loopDirection: "Forward" | "Reverse" | "PingPong" | "PingPongReverse";
    color?: [number, number, number];
  }>;
  palette: Array<{
    index: number;
    r: number;
    g: number;
    b: number;
    a: number;
    hex: string;
    name?: string;
  }>;
  slices: Array<{
    name: string;
    keys: Array<{
      frameNumber: number;
      x: number;
      y: number;
      width: number;
      height: number;
      pivot?: { x: number; y: number };
      normalizedPivot50Ppu?: { x: number; y: number };
    }>;
  }>;
}

export type EditorOperationReply =
  | { error: string }
  | {
      png: string;
      revision?: number;
      inspection?: BespritedDocumentInspection;
    };

export const editorReference = z.object({
  project: z.string().uuid(),
  asset: z.string().regex(/^[0-9a-f]{64}$/),
  card: z.string().max(256).optional(),
  texture: z.string().max(256).optional(),
});

const shorthandCoordinatePairSchema = z.tuple([index, index]);

export function normalizeCoordinatePoint(raw: unknown): CoordinatePoint {
  if (Array.isArray(raw)) {
    const [x, y] = shorthandCoordinatePairSchema.parse(raw);
    return { x, y };
  }
  return coordinatePointSchema.parse(raw);
}

/**
 * Deterministic 1-pixel integer Bresenham line rasterizer across 2..N waypoints.
 */
export function rasterizeBresenhamPath(rawWaypoints: unknown): CoordinatePoint[] {
  if (!Array.isArray(rawWaypoints) || rawWaypoints.length < 2 || rawWaypoints.length > 512) {
    throw new Error("Brush path requires between 2 and 512 coordinate waypoints.");
  }
  const waypoints = rawWaypoints.map(normalizeCoordinatePoint);
  const points: CoordinatePoint[] = [];
  const seen = new Set<string>();
  const pushUnique = (x: number, y: number) => {
    const k = `${x},${y}`;
    if (!seen.has(k)) {
      seen.add(k);
      points.push({ x, y });
    }
  };

  for (let i = 0; i < waypoints.length - 1; i++) {
    let x0 = waypoints[i].x;
    let y0 = waypoints[i].y;
    const x1 = waypoints[i + 1].x;
    const y1 = waypoints[i + 1].y;
    const dx = Math.abs(x1 - x0);
    const sx = x0 < x1 ? 1 : -1;
    const dy = -Math.abs(y1 - y0);
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    while (true) {
      pushUnique(x0, y0);
      if (points.length > 4096) {
        throw new Error("Rasterized brush path exceeds 4096 pixels.");
      }
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  return points;
}

function defaultRgbaForPaletteIndex(paletteIndex?: number): RgbaTuple {
  if (paletteIndex !== undefined && DEFAULT_SPELLSOURCE_PALETTE[paletteIndex]) {
    const c = DEFAULT_SPELLSOURCE_PALETTE[paletteIndex];
    return [c.r, c.g, c.b, c.a];
  }
  return [53, 47, 68, 255];
}

/**
 * Normalizes canonical `[{ x, y, rgba }]` objects, `{ x, y, paletteIndex }`, or shorthand
 * `[[x, y], ...]` coordinate pairs combined with a shared `defaultRgba` / `defaultPaletteIndex`
 * into validated `PaintPixel[]` (100% compatible with `@hiddenswitch/besprited-mcp`).
 */
export function normalizePaintPixels(
  input: unknown,
  defaultRgba?: RgbaTuple,
  defaultPaletteIndex?: number
): PaintPixel[] {
  const validatedPaletteIdx =
    defaultPaletteIndex !== undefined ? paletteIdxSchema.parse(defaultPaletteIndex) : undefined;
  const validatedDefault = rgbaTupleSchema.parse(
    defaultRgba ?? defaultRgbaForPaletteIndex(validatedPaletteIdx)
  );
  if (!Array.isArray(input) || input.length < 1 || input.length > 4096) {
    throw new Error("Paint requires between 1 and 4096 pixels.");
  }
  return input.map((entry) => {
    if (Array.isArray(entry)) {
      const [x, y] = shorthandCoordinatePairSchema.parse(entry);
      return {
        x,
        y,
        rgba: validatedDefault,
        ...(validatedPaletteIdx !== undefined ? { paletteIndex: validatedPaletteIdx } : {}),
      };
    }
    if (entry && typeof entry === "object") {
      const rec = entry as {
        x?: unknown;
        y?: unknown;
        rgba?: unknown;
        paletteIndex?: unknown;
      };
      const entryPalIdx =
        rec.paletteIndex !== undefined
          ? paletteIdxSchema.parse(rec.paletteIndex)
          : validatedPaletteIdx;
      const entryRgba =
        rec.rgba !== undefined
          ? rgbaTupleSchema.parse(rec.rgba)
          : defaultRgba ?? defaultRgbaForPaletteIndex(entryPalIdx);
      return paintPixelSchema.parse({
        x: rec.x,
        y: rec.y,
        rgba: entryRgba,
        ...(entryPalIdx !== undefined && rec.rgba === undefined
          ? { paletteIndex: entryPalIdx }
          : {}),
      });
    }
    return paintPixelSchema.parse(entry);
  });
}

function normalizeStrokePointsAndPixels(obj: {
  pixels?: unknown;
  path?: unknown;
  rgba?: unknown;
  paletteIndex?: unknown;
}): {
  pixels: PaintPixel[];
  paletteIndex?: number;
  rgba?: RgbaTuple;
} {
  const palIdx =
    obj.paletteIndex !== undefined ? paletteIdxSchema.parse(obj.paletteIndex) : undefined;
  const fallbackRgba = obj.rgba !== undefined ? rgbaTupleSchema.parse(obj.rgba) : undefined;

  const combinedRaw: unknown[] = [];
  if (obj.path !== undefined) {
    for (const pt of rasterizeBresenhamPath(obj.path)) {
      combinedRaw.push(pt);
    }
  }
  if (obj.pixels !== undefined) {
    if (!Array.isArray(obj.pixels)) {
      throw new Error("Paint pixels must be an array.");
    }
    combinedRaw.push(...obj.pixels);
  }
  if (combinedRaw.length === 0) {
    throw new Error("Stroke requires pixels or a 2..512 waypoint path.");
  }

  return {
    pixels: normalizePaintPixels(combinedRaw, fallbackRgba, palIdx),
    ...(palIdx !== undefined ? { paletteIndex: palIdx } : {}),
    ...(fallbackRgba !== undefined ? { rgba: fallbackRgba } : {}),
  };
}

export function parseEditorAction(raw: unknown): EditorAction {
  if (raw && typeof raw === "object") {
    const action = (raw as { action?: unknown }).action;
    if (action === "paint") {
      const obj = raw as {
        action: "paint";
        frame?: unknown;
        tag?: unknown;
        tagFrameOffset?: unknown;
        layer?: unknown;
        layerName?: unknown;
        paletteIndex?: unknown;
        pixels?: unknown;
        path?: unknown;
        rgba?: unknown;
      };
      const normalized = normalizeStrokePointsAndPixels(obj);
      return editorActions.parse({
        action: "paint",
        ...(obj.frame !== undefined ? { frame: obj.frame } : {}),
        ...(obj.tag !== undefined ? { tag: obj.tag } : {}),
        ...(obj.tagFrameOffset !== undefined ? { tagFrameOffset: obj.tagFrameOffset } : {}),
        ...(obj.layer !== undefined ? { layer: obj.layer } : {}),
        ...(obj.layerName !== undefined ? { layerName: obj.layerName } : {}),
        ...(normalized.paletteIndex !== undefined
          ? { paletteIndex: normalized.paletteIndex }
          : {}),
        pixels: normalized.pixels,
      });
    }

    if (action === "edit_batch") {
      const obj = raw as { action: "edit_batch"; operations?: unknown };
      if (!Array.isArray(obj.operations)) {
        throw new Error("edit_batch requires a non-empty operations array.");
      }
      const normalizedOps = obj.operations.map((sub) => {
        if (sub && typeof sub === "object" && (sub as { type?: unknown }).type === "stroke") {
          const s = sub as {
            type: "stroke";
            frame?: unknown;
            tag?: unknown;
            tagFrameOffset?: unknown;
            layer?: unknown;
            layerName?: unknown;
            paletteIndex?: unknown;
            rgba?: unknown;
            pixels?: unknown;
            path?: unknown;
          };
          const normalized = normalizeStrokePointsAndPixels(s);
          return {
            type: "stroke",
            ...(s.frame !== undefined ? { frame: s.frame } : {}),
            ...(s.tag !== undefined ? { tag: s.tag } : {}),
            ...(s.tagFrameOffset !== undefined ? { tagFrameOffset: s.tagFrameOffset } : {}),
            ...(s.layer !== undefined ? { layer: s.layer } : {}),
            ...(s.layerName !== undefined ? { layerName: s.layerName } : {}),
            ...(normalized.paletteIndex !== undefined
              ? { paletteIndex: normalized.paletteIndex }
              : {}),
            ...(normalized.rgba !== undefined ? { rgba: normalized.rgba } : {}),
            pixels: normalized.pixels,
          };
        }
        return sub;
      });
      return editorActions.parse({
        action: "edit_batch",
        operations: normalizedOps,
      });
    }
  }

  return editorActions.parse(raw);
}
