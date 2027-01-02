import type { UIMessageChunk } from "ai";
import type Redis from "ioredis";
import { getOptionalRedisClient } from "../../lib/redis-client";
import {
  coalesceChunks,
  reasoningKey,
  savedPartsFromChunks,
  type ActivityTiming,
  type ChatOutcome,
  type SavedPart,
} from "../../lib/authoring-chat-stream";
import { sanitizeWorkshopToolError } from "../../lib/authoring-error-display";
import type { AuthoringStreamEventRecord } from "../../lib/authoring-types";
import type { AuthoringChatMessageRecord, AuthoringGraphQLDataClient } from "./graphql-data-client";

const LEASE_SECONDS = 30;
const HEARTBEAT_MS = 5_000;
const FLUSH_MS = 250;
const POLL_MS = 1_000;
/** A finished response stays readable for a browser that loaded its ID just before it finished. */
const FINISHED_MS = 60_000;

type Status = AuthoringChatMessageRecord["status"];

export class ChatRunActiveError extends Error {
  readonly statusCode = 409;
  constructor() {
    super("A response is still running in this chat.");
  }
}

export interface ChatRunOptions {
  threadId: string;
  projectId: string;
  messageId: string;
  gqlClient: Pick<AuthoringGraphQLDataClient, "appendStreamEvents"> & Partial<Pick<AuthoringGraphQLDataClient, "getStreamEvents">> | null;
  onPersist?: (status: Status, partsJson: SavedPart[]) => Promise<void>;
}

// Next.js can load a module once per API route. Runs belong to the process.
const shared = globalThis as typeof globalThis & {
  spellsourceChatRuns?: Map<string, ChatRun>;
  spellsourceChatRedis?: Redis | null;
  spellsourceChatSigtermRegistered?: boolean;
};
const runs = (shared.spellsourceChatRuns ??= new Map<string, ChatRun>());

export function redis(): Redis | null {
  if (shared.spellsourceChatRedis !== undefined) return shared.spellsourceChatRedis;
  return (shared.spellsourceChatRedis = getOptionalRedisClient("chat"));
}

export const runKey = (threadId: string) => "spellsource:chat-run:" + threadId;
const stopKey = (messageId: string) => "spellsource:chat-stop:" + messageId;

/**
 * One assistant response. The server owns it: browsers read it, and the response
 * continues and saves itself when none are connected.
 */
export class ChatRun {
  readonly chunks: UIMessageChunk[] = [];
  private readonly controller = new AbortController();
  private changed = Promise.withResolvers<void>();
  private finished = false;
  private settled = false;
  private interrupted = false;
  private persisted = false;
  private persistHandler?: (status: Status, partsJson: SavedPart[]) => Promise<void>;
  private ending: UIMessageChunk = { type: "finish" };
  private readonly open = new Map<string, UIMessageChunk>();
  private readonly toolNames = new Map<string, string>();
  private reasoningCount = 0;
  private readonly reasoning = new Map<string, string>();
  private pending: UIMessageChunk[] = [];
  private nextSeq = 1;
  private flushTimer?: NodeJS.Timeout;
  private flushing: Promise<void> = Promise.resolve();
  private heartbeat?: NodeJS.Timeout;

  private static activeRunRegistry(): Set<string> {
    const key = Symbol.for("spellsource.activeChatRuns");
    const g = globalThis as Record<symbol, unknown>;
    if (!(g[key] instanceof Set)) {
      g[key] = new Set<string>();
    }
    return g[key] as Set<string>;
  }

  private constructor(readonly options: ChatRunOptions) {
    this.persistHandler = options.onPersist;
  }

  /** Claims the conversation, or throws when a response is already running in it. */
  static async claim(options: ChatRunOptions): Promise<ChatRun> {
    const { threadId, messageId } = options;
    const current = runs.get(threadId);
    if (current && !current.finished) throw new ChatRunActiveError();
    const run = new ChatRun(options);
    runs.set(threadId, run);
    const claimed = await redis()?.set(runKey(threadId), messageId, "EX", LEASE_SECONDS, "NX").catch(() => null);
    if (claimed === null) {
      if (current) runs.set(threadId, current);
      else runs.delete(threadId);
      throw new ChatRunActiveError();
    }
    run.heartbeat = setInterval(() => void run.renew(), HEARTBEAT_MS);
    run.heartbeat.unref?.();
    ChatRun.activeRunRegistry().add(messageId);
    return run;
  }

  get signal() { return this.controller.signal; }
  get messageId() { return this.options.messageId; }
  get isFinished() { return this.finished; }
  get wasInterrupted() { return this.interrupted; }

  setPersistHandler(handler: (status: Status, partsJson: SavedPart[]) => Promise<void>) {
    this.persistHandler = handler;
  }

  stop() { this.controller.abort(); }

  /** Marks the run interrupted due to pod shutdown or lost writer lease, saves progress, and releases the lease. */
  async interruptAndSave(): Promise<void> {
    if (this.finished) return;
    this.interrupted = true;
    this.controller.abort();
    this.settle("interrupted");
    await this.flush();
    if (!this.persisted && this.persistHandler) {
      this.persisted = true;
      await this.persistHandler("ERROR", this.savedParts()).catch(error =>
        console.warn("Could not persist interrupted chat run:", error)
      );
    }
    await this.finish();
  }

  private async renew() {
    const client = redis();
    if (!client) return;
    try {
      const owned = await client.eval(
        "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('EXPIRE',KEYS[1],ARGV[2]) end return 0",
        1, runKey(this.options.threadId), this.messageId, LEASE_SECONDS);
      if (!owned) {
        this.interrupted = true;
        this.controller.abort();
        return;
      }
      if (await client.getdel(stopKey(this.messageId))) this.stop();
    } catch { /* The next heartbeat retries. */ }
  }

  append(chunk: UIMessageChunk) {
    if (this.finished) return;
    if (chunk.type === "data-followUp") {
      // A provider need not close its text segments when we stop a step.
      // End them before the new user instruction, never close a running tool.
      for (const end of Array.from(this.open.values()))
        if (end.type === "text-end" || end.type === "reasoning-end") this.append(end);
    }
    let normalized = withoutProviderMetadata(chunk);
    if (
      (normalized.type === "tool-input-error" || normalized.type === "tool-output-error") &&
      normalized.errorText !== "Stopped" &&
      normalized.errorText !== "Interrupted"
    ) {
      const toolName = "toolName" in normalized && typeof normalized.toolName === "string"
        ? normalized.toolName
        : this.toolNames.get(normalized.toolCallId);
      normalized = {
        ...normalized,
        errorText: sanitizeWorkshopToolError(normalized.errorText, toolName).message,
      };
    }
    this.push(normalized);
    switch (normalized.type) {
      case "text-start":
        this.open.set("text:" + normalized.id, { type: "text-end", id: normalized.id });
        break;
      case "text-end":
        this.open.delete("text:" + normalized.id);
        break;
      case "reasoning-start": {
        const key = reasoningKey(this.reasoningCount++);
        this.reasoning.set(normalized.id, key);
        this.open.set("reasoning:" + normalized.id, { type: "reasoning-end", id: normalized.id });
        this.mark(key, { startedAt: Date.now() });
        break;
      }
      case "reasoning-end":
        this.open.delete("reasoning:" + normalized.id);
        this.mark(this.reasoning.get(normalized.id), { finishedAt: Date.now() });
        break;
      case "tool-input-start":
      case "tool-input-available":
        this.toolNames.set(normalized.toolCallId, normalized.toolName);
        if (!this.open.has(normalized.toolCallId)) this.mark(normalized.toolCallId, { startedAt: Date.now() });
        this.open.set(normalized.toolCallId, { type: "tool-output-error", toolCallId: normalized.toolCallId, errorText: "Stopped" });
        break;
      case "tool-input-error":
      case "tool-output-available":
      case "tool-output-error":
        if ("preliminary" in normalized && normalized.preliminary) break;
        this.open.delete(normalized.toolCallId);
        this.mark(normalized.toolCallId, { finishedAt: Date.now() });
        break;
    }
  }

  /** Records when an activity ran, or how far it has progressed. */
  mark(key: string | undefined, timing: ActivityTiming) {
    if (key) this.push({ type: "message-metadata", messageMetadata: { activity: { [key]: timing } } });
  }

  private push(chunk: UIMessageChunk) {
    if (this.finished) return;
    this.chunks.push(chunk);
    this.pending.push(chunk);
    this.flushTimer ??= setTimeout(() => void this.flush(), FLUSH_MS);
    this.notify();
  }

  private notify() {
    const { resolve } = this.changed;
    this.changed = Promise.withResolvers<void>();
    resolve();
  }

  flush(): Promise<void> {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const { threadId, projectId, messageId, gqlClient } = this.options;
    const createdAt = new Date().toISOString();
    const events: AuthoringStreamEventRecord[] = coalesceChunks(this.pending.splice(0)).map(chunk => ({
      threadId, projectId, messageId, seq: this.nextSeq++, createdAt, chunkJson: chunk as unknown as Record<string, unknown>,
    }));
    if (events.length && gqlClient) {
      this.flushing = this.flushing.then(async () => {
        let remaining = events;
        for (let attempt = 0; ; attempt++) {
          try {
            if (attempt && gqlClient.getStreamEvents) {
              // A lost acknowledgement can leave a committed prefix of this batch.
              const rows = await gqlClient.getStreamEvents(threadId, events[0].seq - 1, messageId);
              const saved = new Set(rows?.map(row => row.seq));
              remaining = events.filter(event => !saved.has(event.seq));
            }
            if (remaining.length) await gqlClient.appendStreamEvents(remaining);
            return;
          } catch (error) {
            if (attempt >= 3) throw error;
            await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt));
          }
        }
      })
        .catch(error => console.error("Could not save chat progress:", error));
    }
    return this.flushing;
  }

  /**
   * Reads the agent's stream to its end, a failure or a stop. Every ending closes the
   * parts that are still open, so a live view and a saved view settle the same way.
   */
  async consume(stream: ReadableStream<UIMessageChunk>, onFailure?: (cause: unknown) => void): Promise<Status> {
    const reader = stream.getReader();
    const aborted = new Promise<"aborted">(resolve => {
      if (this.signal.aborted) resolve("aborted");
      else this.signal.addEventListener("abort", () => resolve("aborted"), { once: true });
    });
    let finish: UIMessageChunk | undefined;
    let failed = false;
    try {
      while (true) {
        const next = await Promise.race([reader.read(), aborted]);
        if (next === "aborted" || next.done) break;
        const chunk = next.value;
        if (chunk.type === "abort") break;
        if (chunk.type === "error") {
          if (!failed && !this.signal.aborted) onFailure?.(new Error(chunk.errorText));
          failed = true;
        } else if (chunk.type === "finish") finish = chunk;
        else if (chunk.type === "start") {
          if (!this.settled) this.append({ ...chunk, messageId: this.messageId });
        }
        else if (!chunk.type.startsWith("data-")) this.append(chunk);
      }
    } catch (error) {
      if (!failed && !this.signal.aborted) onFailure?.(error);
      failed = true;
    }
    void reader.cancel().catch(() => undefined);
    if (finish) this.ending = finish;
    const interrupted = this.interrupted;
    const stopped = !interrupted && this.signal.aborted;
    this.settle(interrupted ? "interrupted" : stopped ? "stopped" : failed ? "failed" : undefined);
    await this.flush();
    return interrupted ? "ERROR" : stopped ? "ABORTED" : failed ? "ERROR" : "COMPLETE";
  }

  private settle(outcome?: ChatOutcome) {
    if (this.settled) return;
    this.settled = true;
    for (const chunk of Array.from(this.open.values())) {
      this.append(chunk.type === "tool-output-error" && outcome !== "stopped" ? { ...chunk, errorText: "Interrupted" } : chunk);
    }
    if (outcome) this.push({ type: "message-metadata", messageMetadata: { outcome } });
  }

  savedParts(): SavedPart[] { return compactSavedPartsForWire(savedPartsFromChunks(this.chunks)); }

  reasoningSummary(): string {
    return this.savedParts()
      .flatMap((part) => (part.type === "reasoning" && part.text ? [part.text] : []))
      .join("\n\n");
  }

  /**
   * Releases the conversation, then tells readers the response has ended. A browser can
   * send its next message as soon as it sees the end, so save the final message first.
   */
  async finish(): Promise<void> {
    if (this.finished) return;
    if (!this.settled) this.settle("failed");
    await this.flush();
    clearInterval(this.heartbeat);
    const { threadId } = this.options;
    await redis()?.eval("if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end",
      1, runKey(threadId), this.messageId).catch(() => undefined);
    this.chunks.push(this.ending);
    this.finished = true;
    ChatRun.activeRunRegistry().delete(this.messageId);
    this.notify();
    setTimeout(() => { if (runs.get(threadId) === this) runs.delete(threadId); }, FINISHED_MS).unref?.();
  }

  /** Every chunk so far, then each new one until the response ends. */
  async *read(signal?: AbortSignal): AsyncGenerator<UIMessageChunk> {
    const gone = new Promise<void>(resolve => signal?.addEventListener("abort", () => resolve(), { once: true }));
    let sentStart = false;
    // Flush an initial start chunk immediately when the run is still warming up so
    // reconnecting browsers transition into streaming state without blocking for the first token.
    if (this.chunks.length === 0 && !this.finished && !signal?.aborted) {
      sentStart = true;
      yield { type: "start", messageId: this.messageId };
    }
    for (let index = 0; !signal?.aborted;) {
      if (index < this.chunks.length) {
        const chunk = this.chunks[index++];
        if (chunk.type === "start") {
          if (sentStart) continue;
          sentStart = true;
        }
        yield chunk;
        if (chunk.type === "finish") return;
      } else if (this.finished) return;
      else await Promise.race([this.changed.promise, gone]);
    }
  }
}

/** Flushes, marks interrupted, persists, and releases leases for all active runs during pod shutdown. */
export async function shutdownActiveRuns(): Promise<void> {
  const active = [...runs.values()].filter(run => !run.isFinished);
  if (!active.length) return;
  await Promise.allSettled(active.map(run => run.interruptAndSave()));
}

if (typeof process !== "undefined" && typeof process.once === "function" && !shared.spellsourceChatSigtermRegistered) {
  shared.spellsourceChatSigtermRegistered = true;
  process.once("SIGTERM", () => {
    void shutdownActiveRuns();
  });
}

function withoutProviderMetadata(chunk: UIMessageChunk): UIMessageChunk {
  if (!("providerMetadata" in chunk)) return chunk;
  const { providerMetadata: _providerMetadata, ...rest } = chunk;
  return rest as UIMessageChunk;
}

/** The message still being written in a conversation, on this server or another one. */
export async function activeMessageId(threadId: string): Promise<string | null> {
  const run = runs.get(threadId);
  if (run && !run.isFinished) return run.messageId;
  return (await redis()?.get(runKey(threadId)).catch(() => null)) ?? null;
}

/** Returns false when the conversation has no running response. */
export async function stopActiveRun(threadId: string, canStop: (messageId: string) => Promise<boolean>): Promise<boolean> {
  const messageId = await activeMessageId(threadId);
  if (!messageId || !(await canStop(messageId))) return false;
  const run = runs.get(threadId);
  if (run?.messageId === messageId) run.stop();
  else await redis()?.set(stopKey(messageId), "1", "EX", LEASE_SECONDS);
  return true;
}

type Reader = Pick<AuthoringGraphQLDataClient, "getStreamEvents" | "getThreadMessages" | "upsertChatMessage">;

/** Responses saved before this format hold the agent's own events, with their fields in a payload. */
function toUIChunk(event: Record<string, unknown>): UIMessageChunk {
  const payload = event.payload as Record<string, unknown> | undefined;
  return (payload ? { ...payload, type: event.type, delta: payload.text } : event) as unknown as UIMessageChunk;
}

async function savedChunks(client: Reader, threadId: string, messageId: string, afterSeq = 0) {
  const events = (await client.getStreamEvents(threadId, afterSeq, messageId)) ?? [];
  return {
    lastSeq: events.reduce((last, event) => Math.max(last, event.seq), afterSeq),
    // The database adds its own closing event, with the message status, when the message is saved.
    chunks: events.filter(event => !("status" in event.chunkJson)).map(event => toUIChunk(event.chunkJson)),
  };
}

/** Saves what a lost server had streamed, so the chat does not wait for it forever. */
async function saveInterrupted(client: Reader, row: AuthoringChatMessageRecord): Promise<AuthoringChatMessageRecord> {
  const { chunks } = await savedChunks(client, row.threadId, row.id);
  const parts = savedPartsFromChunks(chunks);
  const hasOutcome = parts.some(part => part.type === "outcome");
  const saved: AuthoringChatMessageRecord = {
    ...row,
    status: "ERROR",
    partsJson: hasOutcome ? parts : [...parts, { type: "outcome", outcome: "interrupted" }],
  };
  // A reader without write access still sees the recovered text.
  await client.upsertChatMessage(saved).catch(error => console.warn("Could not close an interrupted response:", error));
  return saved;
}

export interface ActiveChat {
  messageId: string;
  /** Tools that finished before this load. Their one-time effects must not run again. */
  finishedToolCallIds: string[];
}

async function activeChatInfo(client: Reader, threadId: string, messageId: string): Promise<ActiveChat> {
  const run = runs.get(threadId);
  const chunks = run?.messageId === messageId ? run.chunks : (await savedChunks(client, threadId, messageId)).chunks;
  return {
    messageId,
    finishedToolCallIds: chunks.flatMap(chunk => chunk.type === "tool-output-available" ? [chunk.toolCallId] : []),
  };
}

function compactToolOutputPayload(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  let changed = false;
  const next: Record<string, unknown> = { ...obj };

  // 1. Historical webglCommands are never re-dispatched for restoredToolIds.
  if ("webglCommands" in next) {
    delete next.webglCommands;
    changed = true;
  }

  // 2. Strip duplicate base64Data / dataUrl from media items that already have a URL.
  if (Array.isArray(next.media)) {
    let mediaChanged = false;
    const compactedMedia = next.media.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const m = item as Record<string, unknown>;
      const hasUrl = typeof m.url === "string" && m.url.trim().length > 0;
      if (hasUrl && ("base64Data" in m || "dataUrl" in m)) {
        const copy = { ...m };
        delete copy.base64Data;
        delete copy.dataUrl;
        mediaChanged = true;
        return copy;
      }
      return item;
    });
    if (mediaChanged) {
      next.media = compactedMedia;
      changed = true;
    }
  }

  // 3. Prune full-project cardsMap snapshots down to only updatedCardKeys when present.
  if (
    Array.isArray(next.updatedCardKeys) &&
    next.updatedCardKeys.length > 0 &&
    next.cardsMap &&
    typeof next.cardsMap === "object" &&
    !Array.isArray(next.cardsMap)
  ) {
    const keep = new Set(next.updatedCardKeys.filter((k): k is string => typeof k === "string"));
    const fullMap = next.cardsMap as Record<string, unknown>;
    const fullKeys = Object.keys(fullMap);
    if (fullKeys.length > keep.size) {
      const pruned: Record<string, unknown> = {};
      for (const k of keep) {
        if (k in fullMap) pruned[k] = fullMap[k];
      }
      next.cardsMap = pruned;
      changed = true;
    }
  }

  // 4. Recurse into structuredContent if present.
  if (next.structuredContent && typeof next.structuredContent === "object" && !Array.isArray(next.structuredContent)) {
    const compactedStructured = compactToolOutputPayload(next.structuredContent);
    if (compactedStructured !== next.structuredContent) {
      next.structuredContent = compactedStructured;
      changed = true;
    }
  }

  return changed ? next : raw;
}

/**
 * Strips redundant historical bloat (base64Data duplicated next to a URL, full-project
 * cardsMap copies for unrelated cards, and already-dispatched webglCommands) from saved
 * conversation parts so multi-megabyte threads load in milliseconds.
 */
export function compactSavedPartsForWire(parts: SavedPart[]): SavedPart[] {
  if (!Array.isArray(parts) || parts.length === 0) return parts;
  let anyChanged = false;
  const out = parts.map((part) => {
    if (!part || typeof part !== "object") return part;
    if (part.type === "tool-result" && "output" in part) {
      const compacted = compactToolOutputPayload(part.output);
      if (compacted !== part.output) {
        anyChanged = true;
        return { ...part, output: compacted };
      }
    }
    return part;
  });
  return anyChanged ? out : parts;
}

/** Saved messages, plus the response a browser should attach to. The caller must have checked access. */
export async function loadConversation(client: Reader, threadId: string, rows: AuthoringChatMessageRecord[]):
  Promise<{ messages: AuthoringChatMessageRecord[]; active: ActiveChat | null }> {
  const activeId = await activeMessageId(threadId);
  const messages: AuthoringChatMessageRecord[] = [];
  let active: ActiveChat | null = null;
  let sawActiveRow = false;
  for (const row of rows) {
    if (row.id === activeId) sawActiveRow = true;
    if (row.status !== "STREAMING") messages.push(row);
    else if (row.id === activeId) {
      active = await activeChatInfo(client, threadId, row.id);
    } else {
      // The run may have saved itself between reading the rows and checking for it.
      const latest = (await client.getThreadMessages(threadId)).find(message => message.id === row.id);
      if (latest) messages.push(latest.status === "STREAMING" ? await saveInterrupted(client, latest) : latest);
    }
  }
  // A refresh can land after ChatRun.claim() but before the STREAMING row is committed to Postgres.
  if (activeId && !sawActiveRow) {
    active = await activeChatInfo(client, threadId, activeId);
  }
  const compactedMessages = messages.map((msg) => {
    if (!Array.isArray(msg.partsJson) || msg.partsJson.length === 0) return msg;
    const compactedParts = compactSavedPartsForWire(msg.partsJson as SavedPart[]);
    return compactedParts === msg.partsJson ? msg : { ...msg, partsJson: compactedParts };
  });
  return { messages: compactedMessages, active };
}

/** Replays a response from its start and follows it to its end, or returns null when it does not exist. */
export async function followRun(client: Reader, threadId: string, messageId: string, signal?: AbortSignal):
  Promise<AsyncGenerator<UIMessageChunk> | null> {
  const run = runs.get(threadId);
  if (run?.messageId === messageId) return run.read(signal);
  const row = (await client.getThreadMessages(threadId)).find(message => message.id === messageId);
  if (row) {
    if (row.role !== "assistant") return null;
    return followSaved(client, threadId, messageId, signal);
  }
  if ((await activeMessageId(threadId)) === messageId) {
    return followSaved(client, threadId, messageId, signal);
  }
  return null;
}

async function* followSaved(client: Reader, threadId: string, messageId: string, signal?: AbortSignal): AsyncGenerator<UIMessageChunk> {
  let afterSeq = 0;
  const openClosers = new Map<string, UIMessageChunk>();
  let sawOutcome = false;
  let sentStart = false;
  while (!signal?.aborted) {
    const row = (await client.getThreadMessages(threadId)).find(message => message.id === messageId);
    const active = await activeMessageId(threadId);
    const ended = (row ? row.status !== "STREAMING" : false) || active !== messageId;
    const { chunks, lastSeq } = await savedChunks(client, threadId, messageId, afterSeq);
    afterSeq = lastSeq;
    if (!ended && chunks.length === 0 && !sentStart) {
      sentStart = true;
      yield { type: "start", messageId };
    }
    for (const chunk of chunks) {
      if (chunk.type === "start") {
        if (sentStart) continue;
        sentStart = true;
      } else if (chunk.type === "text-start") openClosers.set("text:" + chunk.id, { type: "text-end", id: chunk.id });
      else if (chunk.type === "text-end") openClosers.delete("text:" + chunk.id);
      else if (chunk.type === "reasoning-start") openClosers.set("reasoning:" + chunk.id, { type: "reasoning-end", id: chunk.id });
      else if (chunk.type === "reasoning-end") openClosers.delete("reasoning:" + chunk.id);
      else if (chunk.type === "tool-input-start" || chunk.type === "tool-input-available") {
        openClosers.set(chunk.toolCallId, { type: "tool-output-error", toolCallId: chunk.toolCallId, errorText: "Interrupted" });
      } else if (chunk.type === "tool-input-error" || chunk.type === "tool-output-available" || chunk.type === "tool-output-error") {
        if (!("preliminary" in chunk && chunk.preliminary)) openClosers.delete(chunk.toolCallId);
      } else if (
        chunk.type === "message-metadata" &&
        chunk.messageMetadata &&
        typeof chunk.messageMetadata === "object" &&
        "outcome" in chunk.messageMetadata
      ) {
        sawOutcome = true;
      }
      yield chunk;
    }
    if (ended) {
      if (!row || row.status === "STREAMING") {
        if (row?.status === "STREAMING") await saveInterrupted(client, row);
        for (const closer of openClosers.values()) yield closer;
        if (!sawOutcome) yield { type: "message-metadata", messageMetadata: { outcome: "interrupted" } };
      }
      yield { type: "finish" };
      return;
    }
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
}

export function chunkStream(chunks: AsyncGenerator<UIMessageChunk>): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    async pull(controller) {
      const { done, value } = await chunks.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() { await chunks.return(undefined); },
  });
}
