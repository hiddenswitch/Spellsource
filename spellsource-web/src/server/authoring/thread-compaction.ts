import {generateValidated, InvalidModelOutput} from "./model-output-recovery";
import { MessageList, type MastraDBMessage } from "@mastra/core/agent";
import { summarizeConversation, type SummarizeModel } from "@mastra/memory";
import type { ModelMessage, UIMessage } from "ai";
import type {
  GenerationContextJson,
  ThreadCompactionCheckpoint,
} from "../../lib/authoring-types";
import { authoringMessageId } from "./message-id";

/**
 * Default high-water token budget for active (uncompacted) messages in an authoring thread
 * before triggering a single Codex / Mastra Observational-Memory compaction step.
 *
 * Tuned near a 400k context window (~380k active context tokens) for frontier models so
 * multi-turn authoring sessions keep full KV-cached context before compacting.
 * Below the threshold, zero historical messages or binary/image parts are modified,
 * preserving 100% byte-identical prefixes for KV prompt caching across turns.
 */
export const DEFAULT_COMPACTION_MAX_ACTIVE_TOKENS = 380_000;
export const DEFAULT_COMPACTION_TARGET_RETAINED_TOKENS = 80_000;

/**
 * Resolves the post-turn compaction threshold for the active model.
 * Uses `DEFAULT_COMPACTION_MAX_ACTIVE_TOKENS` (380k) for 400k+ models, and caps at
 * 90% of `modelContextTokens` (or `modelContextTokens - 20k`, whichever is smaller)
 * for smaller self-hosted models (e.g. 128k/256k vLLM).
 */
export function resolveCompactionMaxActiveTokens(modelContextTokens?: number): number {
  if (typeof modelContextTokens === "number" && Number.isFinite(modelContextTokens) && modelContextTokens > 0) {
    if (modelContextTokens >= 400_000) {
      return DEFAULT_COMPACTION_MAX_ACTIVE_TOKENS;
    }
    return Math.min(
      DEFAULT_COMPACTION_MAX_ACTIVE_TOKENS,
      Math.max(32_000, Math.floor(modelContextTokens * 0.9))
    );
  }
  return DEFAULT_COMPACTION_MAX_ACTIVE_TOKENS;
}
/** Matches OpenAI Codex's `COMPACT_USER_MESSAGE_MAX_TOKENS` (codex-rs/core/src/compact.rs). */
export const COMPACT_USER_MESSAGE_MAX_TOKENS = 20_000;
const ESTIMATED_TOKENS_PER_VISION_IMAGE = 1_500;
const CHARS_PER_TEXT_TOKEN = 3.8;

const OBSERVER_BINARY_KEYS = new Set([
  "base64Data",
  "base64Png",
  "pngBase64",
  "bytecodeB64",
  "asepriteBase64",
  "bytesBase64",
  "diffWebpBase64",
  "beforeBase64",
  "afterBase64",
]);

/** UI-only tool output keys stripped by `toModelOutput` (never sent to the LLM). */
const UI_ONLY_OMITTED_ESTIMATE_KEYS = new Set([
  ...OBSERVER_BINARY_KEYS,
  "strokeDiff",
  "widgetSession",
  "details",
  "diffWebpUrl",
  "beforeUrl",
  "afterUrl",
  "grantToken",
  "cardsMap",
  "resources",
  "webglCommands",
]);

const AUTHORING_OBSERVER_INSTRUCTIONS = [
  "Distill these earlier Spellsource Workshop authoring turns into concise, factual observations.",
  "Preserve exact identifiers needed to continue seamlessly:",
  "- Card keys (`minion_*`, `spell_*`, `weapon_*`, `hero_*`, `class_*`), names, stats, mana costs, and rules text decisions.",
  "- Generated artwork badges (`A1..An`, `B1..Bn`), reference URLs, and pending vs published assignments.",
  "- Sandbox Besprited `.aseprite` file paths, layer names, last known document revision numbers, active editing mode (in-place fix on Generated base vs scratch), Lua scripts, and visual edits completed.",
  "- Workspace skills/guides already read in this thread (so the agent does not waste turns re-reading them unnecessarily).",
  "- Custom Groovy/Java/AssemblyScript scripts, JUnit test results, `ParticleHierarchySpec` VFX details, and active playtest session/snapshot IDs.",
  "- For a battlefield retain its source and retouched PNG paths, manifest and layout paths, scene scale, sprite anchors, layer names, approved composition and outstanding fixes.",
  "- Explicit designer preferences, constraints, and unresolved follow-ups.",
].join("\n");

function estimateStructuredTokens(value: unknown, depth = 0): number {
  if (depth > 8 || value === null || value === undefined) return 0;
  if (typeof value === "string") {
    return Math.ceil(value.length / CHARS_PER_TEXT_TOKEN);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return 2;
  }
  if (Array.isArray(value)) {
    let sum = 2;
    for (const item of value) sum += estimateStructuredTokens(item, depth + 1);
    return sum;
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    let sum = 4;
    for (const [k, v] of Object.entries(rec)) {
      if (UI_ONLY_OMITTED_ESTIMATE_KEYS.has(k) ||
          (k === "particleHierarchyJson" && typeof v === "string" && v.length > 256 && /"(?:base64Png|bytecodeB64)"/.test(v)) ||
          (k === "data" && typeof v === "string" && v.length > 16_000 && /^[A-Za-z0-9+/=]+$/.test(v))) {
        continue;
      }
      sum += Math.ceil(k.length / CHARS_PER_TEXT_TOKEN);
      if (k === "media" && Array.isArray(v)) {
        // formatToolResultForModel converts non-uiOnly `media` PNG entries into vision image blocks (~1,500 tokens each)
        for (const item of v) {
          if (item && typeof item === "object") {
            const recItem = item as { mimeType?: unknown; metadata?: { uiOnly?: unknown } };
            if (recItem.metadata?.uiOnly === true) {
              continue;
            }
            if (recItem.mimeType === "image/png") {
              sum += ESTIMATED_TOKENS_PER_VISION_IMAGE;
              continue;
            }
          }
          sum += estimateStructuredTokens(item, depth + 1);
        }
        continue;
      }
      sum += estimateStructuredTokens(v, depth + 1);
    }
    return sum;
  }
  return 0;
}

export function estimateUIMessageTokens(message: UIMessage): number {
  let tokens = 8;
  for (const part of message.parts ?? []) {
    if (!part || typeof part !== "object") continue;
    const rec = part as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string") {
      tokens += Math.ceil(rec.text.length / CHARS_PER_TEXT_TOKEN);
    } else if (rec.type === "file") {
      const mediaType = typeof rec.mediaType === "string" ? rec.mediaType : "";
      if (mediaType.startsWith("image/")) {
        tokens += ESTIMATED_TOKENS_PER_VISION_IMAGE;
      } else if (typeof rec.url === "string") {
        tokens += Math.ceil(rec.url.length / CHARS_PER_TEXT_TOKEN);
      }
    } else if (rec.type === "reasoning") {
      // Reasoning summaries are compact or omitted on historical turns
      if (typeof rec.text === "string") {
        tokens += Math.min(256, Math.ceil(rec.text.length / CHARS_PER_TEXT_TOKEN));
      }
    } else {
      if ("toolName" in rec && typeof rec.toolName === "string") {
        tokens += Math.ceil(rec.toolName.length / CHARS_PER_TEXT_TOKEN) + 12;
      }
      if ("input" in rec) tokens += estimateStructuredTokens(rec.input, 1);
      if ("output" in rec) tokens += estimateStructuredTokens(rec.output, 1);
      if ("errorText" in rec && typeof rec.errorText === "string") {
        tokens += Math.ceil(rec.errorText.length / CHARS_PER_TEXT_TOKEN);
      }
    }
  }
  return tokens;
}

/**
 * Scrubs raw base64 blobs ONLY inside the temporary copy passed to the compaction Observer
 * (`summarizeConversation`) so the summarizer never overflows on multi-megabyte binary fields.
 * Active thread messages sent to the main model are NEVER scrubbed per turn!
 */
function sanitizeValueForObserverOnly(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    if (
      value.length > 512 &&
      (/^(?:data:[^;]+;base64,)?[A-Za-z0-9+/=\s]+$/.test(value) ||
        /(?:iVBORw0KGgo|\/9j\/|UklGR)[A-Za-z0-9+/=]{450,}/.test(value))
    ) {
      return `[binary:${value.length}chars]`;
    }
    return value.length > 4_000 ? `${value.slice(0, 4_000)}…` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => sanitizeValueForObserverOnly(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (OBSERVER_BINARY_KEYS.has(k) && typeof v === "string" && v.length > 128) {
        out[k] = `[binary:${v.length}chars]`;
        continue;
      }
      out[k] = sanitizeValueForObserverOnly(v, depth + 1);
    }
    return out;
  }
  return value;
}

function toObserverMastraDbMessages(
  messages: UIMessage[],
  threadId: string,
  userSub: string
): MastraDBMessage[] {
  const compactUi: UIMessage[] = messages.map((msg) => {
    const textChunks: string[] = [];
    for (const part of msg.parts ?? []) {
      if (!part || typeof part !== "object") continue;
      const rec = part as unknown as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
        textChunks.push(rec.text.trim());
      } else if ("toolName" in rec && typeof rec.toolName === "string") {
        const cleanIn = sanitizeValueForObserverOnly(rec.input ?? {});
        const cleanOut =
          "errorText" in rec && typeof rec.errorText === "string"
            ? { error: rec.errorText }
            : sanitizeValueForObserverOnly(rec.output ?? {});
        textChunks.push(
          `[Tool ${rec.toolName}] args=${JSON.stringify(cleanIn)} result=${JSON.stringify(cleanOut)}`
        );
      } else if (rec.type === "file") {
        const filename = typeof rec.filename === "string" ? rec.filename : "attachment";
        textChunks.push(`[Attached file: ${filename}]`);
      }
    }
    return {
      id: msg.id,
      role: msg.role,
      parts: [{ type: "text" as const, text: textChunks.join("\n") || "(empty)" }],
    };
  });

  const list = new MessageList({ threadId, resourceId: userSub });
  list.add(compactUi as unknown as Parameters<MessageList["add"]>[0], "memory");
  return list.get.all.db();
}

function buildDeterministicFallbackSummary(messages: UIMessage[]): string {
  const bullets: string[] = [];
  for (const msg of messages) {
    const pieces: string[] = [];
    for (const part of msg.parts ?? []) {
      if (!part || typeof part !== "object") continue;
      const rec = part as unknown as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
        pieces.push(rec.text.trim().replace(/\s+/g, " ").slice(0, 260));
      } else if ("toolName" in rec && typeof rec.toolName === "string") {
        const outRec =
          rec.output && typeof rec.output === "object"
            ? (rec.output as Record<string, unknown>)
            : undefined;
        const summary =
          typeof outRec?.summaryText === "string"
            ? outRec.summaryText.slice(0, 200)
            : typeof rec.errorText === "string"
            ? `error: ${rec.errorText.slice(0, 140)}`
            : "ok";
        pieces.push(`${rec.toolName}(${summary})`);
      }
    }
    if (pieces.length > 0) {
      bullets.push(`- [${msg.role}] ${pieces.join(" | ")}`);
    }
  }
  return bullets.slice(-40).join("\n");
}

function matchesCheckpointBoundary(
  message: UIMessage,
  threadId: string,
  compactedUpToMessageId: string
): boolean {
  if (!message.id || !compactedUpToMessageId) return false;
  if (message.id === compactedUpToMessageId) return true;
  return authoringMessageId(threadId, message.id) === compactedUpToMessageId;
}

function canonicalPersistedMessageId(message: UIMessage, threadId: string): string {
  // Assistant rows saved by chat.ts already have UUID `row.id`; client user messages map via `authoringMessageId`.
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(message.id)) {
    return message.id;
  }
  return authoringMessageId(threadId, message.id);
}

export function isContextLengthOverflowError(error: unknown): boolean {
  const parts: string[] = [];
  if (error instanceof Error) {
    parts.push(error.name, error.message);
    const extra = error as unknown as { responseBody?: unknown; data?: unknown; cause?: unknown };
    if (typeof extra.responseBody === "string") parts.push(extra.responseBody);
    if (extra.data) parts.push(JSON.stringify(extra.data));
    if (extra.cause instanceof Error) parts.push(extra.cause.message);
  } else {
    parts.push(String(error ?? ""));
  }
  return /context_length_exceeded|maximum context length|prompt is too long|input.*too long|exceeds the context window|token limit/i.test(
    parts.join(" ")
  );
}

export interface PrepareThreadWindowOptions {
  messages: UIMessage[];
  threadId: string;
  userSub: string;
  generationContext: GenerationContextJson;
  model: SummarizeModel;
  maxActiveTokens?: number;
  targetRetainedTokens?: number;
  forceCompact?: boolean;
  /**
   * Codex-style whole-thread post-turn compaction: summarizes the entire active thread (including
   * the just-finished assistant turn and prior observations) into a single fresh handoff summary +
   * recent user-only text messages (up to 20k tokens), advancing `compactedUpToMessageId` to the
   * final message so the next user turn begins with a clean window.
   */
  compactAll?: boolean;
  /** When true, only slice from the persisted checkpoint without running compaction on this call. */
  skipAutoCompact?: boolean;
  summarizeFn?: typeof summarizeConversation;
  onCheckpointPersisted?: (nextContext: GenerationContextJson) => Promise<void>;
  abortSignal?: AbortSignal;
}

export interface PreparedThreadWindowResult {
  /** Verbatim suffix of UIMessages after the compaction boundary (untouched for KV prompt caching!). */
  activeMessages: UIMessage[];
  /** Distilled observations covering everything up to `checkpoint.compactedUpToMessageId`, if compacted. */
  observations?: string;
  checkpoint?: ThreadCompactionCheckpoint;
  compactedThisTurn: boolean;
  compactedMessageCount: number;
  estimatedActiveTokens: number;
  summarizerUsage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
}

/**
 * Manages thread context window via Codex / Mastra Observational-Memory cache-boundary compaction:
 * - Below `maxActiveTokens`: zero historical messages or base64 parts are mutated, keeping the
 *   prompt prefix 100% byte-identical turn after turn for full KV cache hits.
 * - Above `maxActiveTokens` (or when `forceCompact` triggers on overflow recovery): compacts the
 *   older prefix once via `@mastra/memory`'s `summarizeConversation()`, appends to the thread's
 *   durable `observations` log, and advances `compactedUpToMessageId` monotonically.
 */
function collectRecentUserTextHistory(messages: UIMessage[], maxTokens: number): string {
  const selected: string[] = [];
  let remaining = maxTokens;
  for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
    const msg = messages[i];
    if (!msg || msg.role !== "user") continue;
    const text = (msg.parts ?? [])
      .filter((p): p is { type: "text"; text: string } => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text.trim())
      .filter(Boolean)
      .join("\n");
    if (!text) continue;
    const tokens = Math.ceil(text.length / CHARS_PER_TEXT_TOKEN);
    if (tokens <= remaining) {
      selected.push(text);
      remaining -= tokens;
    } else if (remaining > 64) {
      selected.push(`…${text.slice(-Math.floor(remaining * CHARS_PER_TEXT_TOKEN))}`);
      remaining = 0;
    }
  }
  if (selected.length === 0) return "";
  selected.reverse();
  return `[Recent User Requests]\n${selected.map((t, idx) => `${idx + 1}. ${t}`).join("\n")}`;
}

export async function prepareCachePreservingThreadWindow(
  options: PrepareThreadWindowOptions
): Promise<PreparedThreadWindowResult> {
  const maxActiveTokens = options.maxActiveTokens ?? DEFAULT_COMPACTION_MAX_ACTIVE_TOKENS;
  const compactAll = Boolean(options.compactAll);
  // On overflow recovery (`forceCompact: true`) or whole-thread compaction (`compactAll: true`),
  // compact all older history cleanly instead of retaining bloated recent assistant/tool turns.
  const targetRetainedTokens =
    options.targetRetainedTokens ??
    (options.forceCompact || compactAll
      ? 0
      : Math.min(DEFAULT_COMPACTION_TARGET_RETAINED_TOKENS, Math.floor(maxActiveTokens * 0.3)));

  const existingCheckpoint = options.generationContext.compaction;
  let startIdx = 0;
  if (existingCheckpoint?.compactedUpToMessageId) {
    const foundIdx = options.messages.findIndex((m) =>
      matchesCheckpointBoundary(m, options.threadId, existingCheckpoint.compactedUpToMessageId)
    );
    if (foundIdx >= 0) {
      startIdx = foundIdx + 1;
    }
  }

  const activeSlice = options.messages.slice(startIdx);
  const perMsgTokens = activeSlice.map(estimateUIMessageTokens);
  const totalActiveTokens = perMsgTokens.reduce((a, b) => a + b, 0);

  if (options.skipAutoCompact || (!options.forceCompact && !compactAll && totalActiveTokens <= maxActiveTokens)) {
    return {
      activeMessages: activeSlice,
      observations: existingCheckpoint?.observations || undefined,
      checkpoint: existingCheckpoint,
      compactedThisTurn: false,
      compactedMessageCount: 0,
      estimatedActiveTokens: totalActiveTokens,
    };
  }

  if (compactAll && activeSlice.length === 0) {
    return {
      activeMessages: activeSlice,
      observations: existingCheckpoint?.observations || undefined,
      checkpoint: existingCheckpoint,
      compactedThisTurn: false,
      compactedMessageCount: 0,
      estimatedActiveTokens: totalActiveTokens,
    };
  }

  // Non-compactAll mode needs >= 2 messages so we retain at least the current incoming user turn.
  if (!compactAll && activeSlice.length < 2) {
    return {
      activeMessages: activeSlice,
      observations: existingCheckpoint?.observations || undefined,
      checkpoint: existingCheckpoint,
      compactedThisTurn: false,
      compactedMessageCount: 0,
      estimatedActiveTokens: totalActiveTokens,
    };
  }

  let toCompact: UIMessage[];
  let retained: UIMessage[];
  if (compactAll) {
    // Codex-style whole-thread compaction: summarize every active message up through the completed turn.
    toCompact = activeSlice;
    retained = [];
  } else {
    // Walk backwards from the end of `activeSlice`, always retaining at least the final message,
    // and snapping `splitIdx` to a `role === "user"` turn boundary so user->assistant/tool pairs stay intact.
    let retainedTokens = perMsgTokens[activeSlice.length - 1] ?? 0;
    let splitIdx = activeSlice.length - 1;
    for (let i = activeSlice.length - 2; i >= 1; i--) {
      const nextTotal = retainedTokens + (perMsgTokens[i] ?? 0);
      if (nextTotal > targetRetainedTokens) {
        break;
      }
      retainedTokens = nextTotal;
      splitIdx = i;
    }
    while (splitIdx < activeSlice.length - 1 && activeSlice[splitIdx]?.role !== "user") {
      retainedTokens -= perMsgTokens[splitIdx] ?? 0;
      splitIdx++;
    }
    if (splitIdx <= 0) {
      splitIdx = 1;
    }
    toCompact = activeSlice.slice(0, splitIdx);
    retained = activeSlice.slice(splitIdx);
  }

  const boundaryMessage = toCompact[toCompact.length - 1]!;
  const summarize = options.summarizeFn ?? summarizeConversation;

  // Include prior compacted observations as the first observer message so the summarizer produces
  // ONE unified, fresh Codex-style handoff summary for the whole thread instead of endlessly appending.
  const observerInput: UIMessage[] = existingCheckpoint?.observations
    ? [
        {
          id: "prior-observations",
          role: "user",
          parts: [
            {
              type: "text",
              text: `[Prior Thread Summary]\n${existingCheckpoint.observations}`,
            },
          ],
        },
        ...toCompact,
      ]
    : toCompact;

  let newObservationBlock = "";
  let summarizerUsage: { inputTokens?: number; outputTokens?: number } | undefined;
  let unifiedSummary = false;
  try {
    const dbMessages = toObserverMastraDbMessages(observerInput, options.threadId, options.userSub);
    const result = await generateValidated(async correction => {
      const output = await summarize({
        model: options.model,
        messages: dbMessages,
        threadId: options.threadId,
        resourceId: options.userSub,
        instructions: AUTHORING_OBSERVER_INSTRUCTIONS + correction,
        abortSignal: options.abortSignal,
      });
      if (!output.summary?.trim()) throw new InvalidModelOutput("Empty conversation summary");
      return output;
    }, options.abortSignal);
    newObservationBlock = result.summary.trim();
    unifiedSummary = true;
    summarizerUsage = result.usage
      ? {
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
        }
      : undefined;
  } catch {
    options.abortSignal?.throwIfAborted();
    newObservationBlock = buildDeterministicFallbackSummary(toCompact);
  }

  const recentUserHistory = collectRecentUserTextHistory(
    compactAll ? options.messages : options.messages.slice(0, startIdx + toCompact.length),
    COMPACT_USER_MESSAGE_MAX_TOKENS
  );

  const summaryBody = unifiedSummary
    ? newObservationBlock
    : existingCheckpoint?.observations
      ? `${existingCheckpoint.observations}\n\n${newObservationBlock}`
      : newObservationBlock;

  const combinedObservations = recentUserHistory
    ? `${summaryBody}\n\n${recentUserHistory}`
    : summaryBody;

  // Bound accumulated observations if a thread compacts dozens of times over days
  const boundedObservations =
    combinedObservations.length > 36_000
      ? `…${combinedObservations.slice(-34_000)}`
      : combinedObservations;

  const nextCheckpoint: ThreadCompactionCheckpoint = {
    compactedUpToMessageId: canonicalPersistedMessageId(boundaryMessage, options.threadId),
    observations: boundedObservations,
    compactionCount: (existingCheckpoint?.compactionCount ?? 0) + 1,
    updatedAt: new Date().toISOString(),
  };

  const nextGenContext: GenerationContextJson = {
    ...options.generationContext,
    compaction: nextCheckpoint,
  };
  await options.onCheckpointPersisted?.(nextGenContext);

  const retainedEstimatedTokens =
    retained.map(estimateUIMessageTokens).reduce((a, b) => a + b, 0) +
    Math.ceil(boundedObservations.length / CHARS_PER_TEXT_TOKEN);

  return {
    activeMessages: retained,
    observations: boundedObservations,
    checkpoint: nextCheckpoint,
    compactedThisTurn: true,
    compactedMessageCount: toCompact.length,
    estimatedActiveTokens: retainedEstimatedTokens,
    summarizerUsage,
  };
}

/**
 * Strips raw base64/binary blobs from `tool-result` JSON payloads (e.g. from retired or unmapped
 * historical tools that no longer have a `toModelOutput` handler in `tools`), while leaving
 * legitimate multimodal `{ type: "image-data" | "image" | "file" }` content parts untouched.
 *
 * Pure and deterministic so KV prompt cache prefixes remain byte-identical across turns.
 */
function stripBinaryStringsFromJson(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    if (value.startsWith("data:image/") && value.length > 256) {
      return `[omitted data URL (${value.length} chars)]`;
    }
    if (value.length > 16_000 && /^[A-Za-z0-9+/=\r\n]+$/.test(value.slice(0, 256))) {
      return `[omitted base64 (${value.length} chars)]`;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripBinaryStringsFromJson(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (UI_ONLY_OMITTED_ESTIMATE_KEYS.has(k) && typeof v === "string" && v.length > 128) {
        out[k] = `[omitted ${k} (${v.length} chars)]`;
      } else {
        out[k] = stripBinaryStringsFromJson(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function stripLeakedBinaryToolOutputs(modelMessages: ModelMessage[]): ModelMessage[] {
  return modelMessages.map((msg) => {
    if (msg.role !== "tool" || !Array.isArray(msg.content)) return msg;
    const nextContent = msg.content.map((part) => {
      if (!part || typeof part !== "object" || part.type !== "tool-result") return part;
      const rec = part as unknown as Record<string, unknown>;
      const output = rec.output as Record<string, unknown> | undefined;
      if (!output || typeof output !== "object") return part;
      if (output.type === "json") {
        return {
          ...rec,
          output: { ...output, value: stripBinaryStringsFromJson(output.value) },
        };
      }
      if (output.type === "text" && typeof output.value === "string" && output.value.length > 16_000) {
        try {
          const parsed = JSON.parse(output.value);
          return {
            ...rec,
            output: { ...output, value: JSON.stringify(stripBinaryStringsFromJson(parsed)) },
          };
        } catch {
          return {
            ...rec,
            output: { ...output, value: stripBinaryStringsFromJson(output.value) },
          };
        }
      }
      return part;
    });
    return { ...msg, content: nextContent } as ModelMessage;
  });
}

/**
 * Prepends the immutable `[Compacted Thread Observations]` exchange at the front of `modelMessages`
 * (never mutating `AUTHORING_SYSTEM_PROMPT`!) so both the static system+tools prefix AND the
 * compacted thread prefix hit KV prompt cache on every subsequent turn.
 */
export function injectCompactedObservationsPrefix(
  modelMessages: ModelMessage[],
  observations: string | undefined
): ModelMessage[] {
  if (!observations || !observations.trim()) {
    return modelMessages;
  }
  const prefix: ModelMessage[] = [
    {
      role: "user",
      content: `[Compacted Thread Observations — Earlier Conversation History]\n${observations.trim()}`,
    },
    {
      role: "assistant",
      content:
        "Understood. Continuing from the compacted thread observations and the recent conversation messages.",
    },
  ];
  return [...prefix, ...modelMessages];
}
