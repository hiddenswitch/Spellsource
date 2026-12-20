import { randomUUID } from "node:crypto";
import {
  createEditorSessionBroker,
  type RegisteredEditor,
  RedisEditorSessionStore,
  type RedisLike,
} from "@hiddenswitch/besprited-mcp/session";
import type { EditorAction as McpEditorAction } from "@hiddenswitch/besprited-mcp/operations";
import sharp from "sharp";
import type { z } from "zod";
import {
  applyStrokeToDocument,
  applyTypedBatchOperations,
  cloneAsepriteDocument,
  compositeFrameToRgba,
  inspectAsepriteDocument,
  packFramesToSpriteSheetRgba,
  readAsepriteDocument,
  resolveDocumentFrameIndex,
  writeAsepriteDocument,
} from "../../lib/aseprite-codec";
import type {
  BespritedDocumentInspection,
  EditorAction,
  editorReference,
  PaintPixel,
} from "../../lib/besprited-operations";
import redis from "../../lib/redis-client";

type Reference = z.infer<typeof editorReference>;

export interface HeadlessDocumentSnapshot {
  bytes: Uint8Array | Buffer;
  revision?: number;
}

export interface HeadlessDocumentStore {
  loadDocument(): Promise<HeadlessDocumentSnapshot | null>;
  saveDocument(bytes: Uint8Array, requestId: string): Promise<{ revision: number }>;
}

export interface BespritedExecutionOutcome {
  editor: RegisteredEditor<Reference>;
  id: string;
  operationId: string;
  png: string;
  revision?: number;
  mode: "live" | "headless";
  inspection?: BespritedDocumentInspection;
}

const LIVE_SECONDS = 30;
const MAX_UNDO_HISTORY = 32;
const IDEMPOTENCY_CACHE_MAX = 256;

const redisStore = new RedisEditorSessionStore<Reference>(
  redis as unknown as RedisLike,
  "workshop:besprited"
);
const broker = createEditorSessionBroker<Reference>(redisStore, {
  liveSeconds: LIVE_SECONDS,
});

export const openEditor = broker.openEditor;
export const closeEditor = broker.closeEditor;
export const pollEditor = broker.pollEditor;
export const answerEditor = broker.answerEditor;

async function renderAsepritePreviewPngBase64(
  bytes: Uint8Array,
  options?: { target?: "viewport" | "cel" | "sheet"; frame?: number; tag?: string }
): Promise<string> {
  const doc = readAsepriteDocument(bytes);
  if (
    options?.target === "cel" ||
    options?.frame !== undefined ||
    options?.tag !== undefined ||
    doc.frames.length <= 1
  ) {
    const fIdx = resolveDocumentFrameIndex(doc, {
      frame: options?.frame,
      tag: options?.tag,
    });
    const rgba = compositeFrameToRgba(doc, fIdx);
    const png = await sharp(Buffer.from(rgba), {
      raw: { width: doc.width, height: doc.height, channels: 4 },
    })
      .png()
      .toBuffer();
    return png.toString("base64");
  }
  const sheet = packFramesToSpriteSheetRgba(doc);
  const png = await sharp(Buffer.from(sheet.rgba), {
    raw: { width: sheet.sheetWidth, height: sheet.sheetHeight, channels: 4 },
  })
    .png()
    .toBuffer();
  return png.toString("base64");
}

interface HeadlessDocSessionState {
  chain: Promise<void>;
  undoStack: Uint8Array[];
  redoStack: Uint8Array[];
  idempotency: Map<string, BespritedExecutionOutcome>;
}

function stepHeadlessHistory(
  direction: "undo" | "redo",
  requestedSteps: number | undefined,
  currentBytes: Uint8Array,
  st: HeadlessDocSessionState
): Uint8Array {
  const sourceStack = direction === "undo" ? st.undoStack : st.redoStack;
  const targetStack = direction === "undo" ? st.redoStack : st.undoStack;
  if (sourceStack.length === 0) {
    throw new Error(
      direction === "undo"
        ? "No headless Besprited edit batches are available to undo."
        : "No undone Besprited edit batches are available to redo."
    );
  }
  let nextBytes = currentBytes;
  const actualSteps = Math.min(Math.max(1, requestedSteps ?? 1), sourceStack.length);
  for (let i = 0; i < actualSteps; i++) {
    targetStack.push(new Uint8Array(nextBytes));
    if (targetStack.length > MAX_UNDO_HISTORY) targetStack.shift();
    nextBytes = sourceStack.pop()!;
  }
  return nextBytes;
}

function toRawWirePaintAction(action: {
  frame?: number;
  layer?: number;
  pixels: PaintPixel[];
}): McpEditorAction {
  return {
    action: "paint",
    ...(action.frame !== undefined ? { frame: action.frame } : {}),
    ...(action.layer !== undefined ? { layer: action.layer } : {}),
    pixels: action.pixels.map(({ x, y, rgba }) => ({ x, y, rgba })),
  };
}

export function createHeadlessBespritedAdapter() {
  const docStates = new Map<string, HeadlessDocSessionState>();

  function getDocState(owner: string, project: string, asset: string): HeadlessDocSessionState {
    const key = `${owner}:${project}:${asset}`;
    let st = docStates.get(key);
    if (!st) {
      st = {
        chain: Promise.resolve(),
        undoStack: [],
        redoStack: [],
        idempotency: new Map(),
      };
      docStates.set(key, st);
    }
    return st;
  }

  function rememberIdempotent(
    st: HeadlessDocSessionState,
    operationId: string,
    outcome: BespritedExecutionOutcome
  ) {
    if (st.idempotency.size >= IDEMPOTENCY_CACHE_MAX) {
      const oldest = st.idempotency.keys().next().value;
      if (oldest !== undefined) st.idempotency.delete(oldest);
    }
    st.idempotency.set(operationId, outcome);
  }

  return {
    async execute(
      owner: string,
      project: string,
      asset: string,
      action: EditorAction,
      store: HeadlessDocumentStore,
      explicitOperationId?: string,
      card?: string,
      texture?: string
    ): Promise<BespritedExecutionOutcome> {
      const st = getDocState(owner, project, asset);
      const operationId = explicitOperationId?.trim() || randomUUID();

      let result!: BespritedExecutionOutcome;
      let failure: unknown;

      const finishHeadless = (
        editor: RegisteredEditor<Reference>,
        png: string,
        revision?: number,
        inspection?: BespritedDocumentInspection
      ) => {
        result = {
          editor,
          id: operationId,
          operationId,
          png,
          revision,
          mode: "headless",
          ...(inspection ? { inspection } : {}),
        };
        rememberIdempotent(st, operationId, result);
      };

      const task = st.chain.then(async () => {
        const cached = st.idempotency.get(operationId);
        if (cached) {
          result = cached;
          return;
        }

        const loaded = await store.loadDocument();
        if (!loaded) {
          throw new Error("Open the artwork in Besprited to edit or capture its live viewport.");
        }

        const currentBytes: Uint8Array = new Uint8Array(loaded.bytes);
        const editor: RegisteredEditor<Reference> = {
          project,
          asset,
          ...(card ? { card } : {}),
          ...(texture ? { texture } : {}),
          session: "headless",
        };

        if (action.action === "inspect") {
          const doc = readAsepriteDocument(currentBytes);
          const inspection = inspectAsepriteDocument(doc);
          const png = await renderAsepritePreviewPngBase64(currentBytes);
          finishHeadless(editor, png, loaded.revision, inspection);
          return;
        }

        if (action.action === "capture") {
          if (action.layer !== undefined || action.layerName !== undefined) {
            const doc = readAsepriteDocument(currentBytes);
            applyTypedBatchOperations(doc, [
              {
                type: "set_layer_visibility",
                ...(action.layer !== undefined ? { layer: action.layer } : {}),
                ...(action.layerName !== undefined ? { layerName: action.layerName } : {}),
                visible:
                  doc.layers[action.layer ?? 0]?.visible ??
                  doc.layers.find((l) => l.name === action.layerName)?.visible ??
                  true,
              },
            ]);
          }
          const png = await renderAsepritePreviewPngBase64(currentBytes, {
            target: action.target,
            frame: action.frame,
            tag: action.tag,
          });
          finishHeadless(editor, png, loaded.revision);
          return;
        }

        if (action.action === "save") {
          const saved = await store.saveDocument(currentBytes, randomUUID());
          const png = await renderAsepritePreviewPngBase64(currentBytes);
          finishHeadless(editor, png, saved.revision);
          return;
        }

        if (action.action === "undo" || action.action === "redo") {
          const nextBytes = stepHeadlessHistory(action.action, action.steps, currentBytes, st);
          const saved = await store.saveDocument(nextBytes, randomUUID());
          const png = await renderAsepritePreviewPngBase64(nextBytes);
          finishHeadless(editor, png, saved.revision);
          return;
        }

        // Transactional paint or edit_batch: clone & apply before touching undo history or storage
        const sourceDoc = readAsepriteDocument(currentBytes);
        let updatedDoc = cloneAsepriteDocument(sourceDoc);
        if (action.action === "paint") {
          applyStrokeToDocument(updatedDoc, action);
        } else if (action.action === "edit_batch") {
          updatedDoc = applyTypedBatchOperations(
            sourceDoc,
            action.operations as unknown as Array<Record<string, unknown>>
          ).doc;
        }

        const encoded = writeAsepriteDocument(updatedDoc);
        st.undoStack.push(new Uint8Array(currentBytes));
        if (st.undoStack.length > MAX_UNDO_HISTORY) st.undoStack.shift();
        st.redoStack = [];

        const saved = await store.saveDocument(encoded, randomUUID());
        const png = await renderAsepritePreviewPngBase64(encoded);
        finishHeadless(editor, png, saved.revision);
      });

      st.chain = task.catch((err) => {
        failure = err;
      });
      await st.chain;
      if (failure !== undefined) throw failure;
      return result;
    },
  };
}

const defaultHeadlessAdapter = createHeadlessBespritedAdapter();
const liveIdempotencyCache = new Map<string, BespritedExecutionOutcome>();

function cacheLiveOutcome(
  cacheKey: string | undefined,
  outcome: BespritedExecutionOutcome
): BespritedExecutionOutcome {
  if (cacheKey) {
    if (liveIdempotencyCache.size >= IDEMPOTENCY_CACHE_MAX) {
      const oldest = liveIdempotencyCache.keys().next().value;
      if (oldest !== undefined) liveIdempotencyCache.delete(oldest);
    }
    liveIdempotencyCache.set(cacheKey, outcome);
  }
  return outcome;
}

function toLiveExecutionOutcome(
  liveRes: {
    editor: RegisteredEditor<Reference>;
    id: string;
    png: string;
    revision?: number;
  },
  opId: string | undefined,
  inspection?: BespritedDocumentInspection
): BespritedExecutionOutcome {
  return {
    editor: liveRes.editor,
    id: opId || liveRes.id,
    operationId: opId || liveRes.id,
    png: liveRes.png,
    revision: liveRes.revision,
    mode: "live",
    ...(inspection ? { inspection } : {}),
  };
}

export async function runEditorOperation(
  user: string,
  project: string,
  card: string,
  asset: string | undefined,
  action: EditorAction,
  options?: {
    operationId?: string;
    headlessStore?: HeadlessDocumentStore;
    fallbackAsset?: string;
    texture?: string;
  }
): Promise<BespritedExecutionOutcome> {
  const opId = options?.operationId?.trim();
  const cacheKey = opId ? `${user}:${project}:${asset ?? card}:${opId}` : undefined;
  if (cacheKey) {
    const hit = liveIdempotencyCache.get(cacheKey);
    if (hit) return hit;
  }

  const liveEditors = await redisStore.listLive(user, project, LIVE_SECONDS);
  const matches = liveEditors.filter((editor) =>
    asset ? editor.asset === asset : card === "active" || editor.card === card
  );

  if (matches.length === 0 && options?.headlessStore) {
    const resolvedAsset = asset ?? options.fallbackAsset ?? "0".repeat(64);
    const outcome = await defaultHeadlessAdapter.execute(
      user,
      project,
      resolvedAsset,
      action,
      options.headlessStore,
      opId,
      card !== "active" ? card : undefined,
      options.texture
    );
    return cacheLiveOutcome(cacheKey, outcome);
  }

  if (matches.length === 1) {
    const liveTarget = matches[0]!;
    if (action.action === "inspect") {
      const cap = await broker.runEditorOperation(user, project, card, liveTarget.asset, {
        action: "capture",
      });
      let inspection: BespritedDocumentInspection | undefined;
      if (options?.headlessStore) {
        const snap = await options.headlessStore.loadDocument();
        if (snap) {
          inspection = inspectAsepriteDocument(readAsepriteDocument(snap.bytes));
        }
      }
      return cacheLiveOutcome(cacheKey, toLiveExecutionOutcome(cap, opId, inspection));
    }

    if (action.action === "edit_batch") {
      if (
        action.operations.length === 1 &&
        action.operations[0].type === "stroke" &&
        Array.isArray(action.operations[0].pixels) &&
        options?.headlessStore
      ) {
        const strokeOp = action.operations[0];
        const snap = await options.headlessStore.loadDocument();
        if (snap) {
          const doc = readAsepriteDocument(snap.bytes);
          const resolved = applyStrokeToDocument(cloneAsepriteDocument(doc), {
            ...strokeOp,
            pixels: strokeOp.pixels!,
          });
          const livePaint: McpEditorAction = {
            action: "paint",
            frame: resolved.frameIndex,
            layer: resolved.layerIndex,
            pixels: resolved.canonicalPixels,
          };
          const liveRes = await broker.runEditorOperation(
            user,
            project,
            card,
            liveTarget.asset,
            livePaint
          );
          return cacheLiveOutcome(cacheKey, toLiveExecutionOutcome(liveRes, opId));
        }
      }
      if (options?.headlessStore) {
        const outcome = await defaultHeadlessAdapter.execute(
          user,
          project,
          liveTarget.asset,
          action,
          options.headlessStore,
          opId,
          liveTarget.card,
          liveTarget.texture
        );
        return cacheLiveOutcome(cacheKey, outcome);
      }
    }

    let wireAction: McpEditorAction;
    if (action.action === "paint") {
      if (
        (action.layerName !== undefined ||
          action.tag !== undefined ||
          action.paletteIndex !== undefined ||
          action.pixels.some((p) => p.paletteIndex !== undefined)) &&
        options?.headlessStore
      ) {
        const snap = await options.headlessStore.loadDocument();
        if (snap) {
          const doc = readAsepriteDocument(snap.bytes);
          const resolved = applyStrokeToDocument(cloneAsepriteDocument(doc), action);
          wireAction = {
            action: "paint",
            frame: resolved.frameIndex,
            layer: resolved.layerIndex,
            pixels: resolved.canonicalPixels,
          };
        } else {
          wireAction = toRawWirePaintAction(action);
        }
      } else {
        wireAction = toRawWirePaintAction(action);
      }
    } else if (action.action === "capture" || action.action === "edit_batch") {
      if (action.action === "edit_batch") {
        throw new Error(
          "Structured edit_batch requires a project document store to resolve frames and tags."
        );
      }
      wireAction = { action: "capture" };
    } else {
      wireAction = action;
    }

    const liveRes = await broker.runEditorOperation(user, project, card, asset, wireAction);
    return cacheLiveOutcome(cacheKey, toLiveExecutionOutcome(liveRes, opId));
  }

  // Delegate 0-match (no headless store) or >1 ambiguous match error handling to canonical broker
  const fallbackAction: McpEditorAction =
    action.action === "undo"
      ? { action: "undo", steps: action.steps }
      : action.action === "redo"
      ? { action: "redo", steps: action.steps }
      : action.action === "save"
      ? { action: "save" }
      : { action: "capture" };
  const fallbackRes = await broker.runEditorOperation(
    user,
    project,
    card,
    asset,
    fallbackAction
  );
  return toLiveExecutionOutcome(fallbackRes, opId);
}
