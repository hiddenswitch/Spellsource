import type {
  ArtVariationBadgeEntry,
  AuthoringStreamEventRecord,
  GenerationContextJson,
} from "../../lib/authoring-types";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";

/**
 * Converts a 0-based series index (0, 1, 2, ..., 25, 26, ...) into Scopely-style
 * variation series prefixes: `A`, `B`, ..., `Z`, `AA`, `AB`, ...
 */
export function seriesIndexToLetters(index: number): string {
  let n = Math.max(0, Math.floor(index));
  let letters = "";
  do {
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return letters;
}

/**
 * Allocates progressive variation badges (`A1..An` on turn 1, `B1..Bn` on turn 2, etc.)
 * and updates `authoring_chat_threads.generation_context_json` immutably.
 */
export function allocateArtVariationBadges(
  existing: GenerationContextJson | null | undefined,
  items: Omit<ArtVariationBadgeEntry, "badge">[]
): {
  nextContext: GenerationContextJson;
  allocated: ArtVariationBadgeEntry[];
  seriesPrefix: string;
} {
  const base: GenerationContextJson = existing
    ? {
        nextSeriesIndex: existing.nextSeriesIndex ?? 0,
        badges: { ...(existing.badges ?? {}) },
      }
    : {
        nextSeriesIndex: 0,
        badges: {},
      };

  if (items.length === 1 && items[0].cardKey && items[0].renderJobId) {
    const [item] = items;
    const prior = Object.values(base.badges).find(entry => entry.cardKey === item.cardKey &&
      entry.renderJobId === item.renderJobId && entry.sha256 === item.sha256);
    if (prior) return { nextContext: base, allocated: [prior], seriesPrefix: prior.badge.replace(/[0-9]+$/, "") };
  }

  const seriesPrefix = seriesIndexToLetters(base.nextSeriesIndex);
  const allocated: ArtVariationBadgeEntry[] = items.map((item, idx) => {
    const badge = `${seriesPrefix}${idx + 1}`;
    const entry: ArtVariationBadgeEntry = {
      ...item,
      badge,
    };
    base.badges[badge] = entry;
    return entry;
  });

  base.nextSeriesIndex += 1;

  return {
    nextContext: base,
    allocated,
    seriesPrefix,
  };
}

/**
 * Resolves badge mentions in natural-language user prompts or tool arguments
 * (e.g., `"assign A2 to Beetle Bash"` or `"A2"` or `"make 4 frost variations of b3"`).
 */
export function resolveBadgeReferences(
  text: string,
  context: GenerationContextJson | null | undefined
): ArtVariationBadgeEntry[] {
  if (!context || !context.badges || !text) {
    return [];
  }
  const matches = text.toUpperCase().match(/\b([A-Z]{1,2}[1-9][0-9]*)\b/g);
  if (!matches) {
    return [];
  }
  const seen = new Set<string>();
  const resolved: ArtVariationBadgeEntry[] = [];
  for (const token of matches) {
    if (!seen.has(token) && context.badges[token]) {
      seen.add(token);
      resolved.push(context.badges[token]);
    }
  }
  return resolved;
}

export function resolveSingleBadge(
  badgeOrSha256: string,
  context: GenerationContextJson | null | undefined
): ArtVariationBadgeEntry | undefined {
  const trimmed = badgeOrSha256.trim();
  const upper = trimmed.toUpperCase();
  if (context?.badges?.[upper]) {
    return context.badges[upper];
  }
  const fromText = resolveBadgeReferences(trimmed, context);
  if (fromText.length > 0) {
    return fromText[0];
  }
  if (context?.badges) {
    return Object.values(context.badges).find((b) => b.sha256 === trimmed);
  }
  return undefined;
}

interface InFlightThreadBuffer {
  threadId: string;
  projectId: string;
  messageId: string;
  status: "STREAMING" | "COMPLETE" | "ERROR";
  nextSeq: number;
  events: AuthoringStreamEventRecord[];
  updatedAtMs: number;
}

const activeThreadBuffers = new Map<string, InFlightThreadBuffer>();

/**
 * Decoupled stream event replay buffer (`authoring_stream_events` + in-memory hot window)
 * enabling deterministic mid-turn browser disconnect / reload recovery via
 * `GET /api/authoring/stream-resume?threadId=...&afterSeq=...` without re-invoking the LLM.
 */
export class AuthoringStreamReplayBuffer {
  private readonly threadId: string;
  private readonly projectId: string;
  private readonly messageId: string;
  private readonly gqlClient: AuthoringGraphQLDataClient | null;
  private pendingFlush: AuthoringStreamEventRecord[] = [];
  private flushTimer: NodeJS.Timeout | undefined;

  constructor(params: {
    threadId: string;
    projectId: string;
    messageId: string;
    gqlClient?: AuthoringGraphQLDataClient | null;
    initialSeq?: number;
  }) {
    this.threadId = params.threadId;
    this.projectId = params.projectId;
    this.messageId = params.messageId;
    this.gqlClient = params.gqlClient ?? null;

    const existing = activeThreadBuffers.get(this.threadId);
    const startSeq =
      params.initialSeq ??
      (existing ? existing.nextSeq : 1);

    activeThreadBuffers.set(this.threadId, {
      threadId: this.threadId,
      projectId: this.projectId,
      messageId: this.messageId,
      status: "STREAMING",
      nextSeq: startSeq,
      events: existing ? [...existing.events] : [],
      updatedAtMs: Date.now(),
    });
  }

  appendChunk(chunkJson: Record<string, unknown>): AuthoringStreamEventRecord {
    const buf = activeThreadBuffers.get(this.threadId)!;
    const record: AuthoringStreamEventRecord = {
      threadId: this.threadId,
      projectId: this.projectId,
      messageId: this.messageId,
      seq: buf.nextSeq++,
      chunkJson,
      createdAt: new Date().toISOString(),
    };
    buf.events.push(record);
    buf.updatedAtMs = Date.now();
    this.pendingFlush.push(record);

    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        void this.flush();
      }, 50);
    }

    return record;
  }

  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    if (this.pendingFlush.length === 0) return;
    const batch = this.pendingFlush.splice(0, this.pendingFlush.length);
    if (this.gqlClient) {
      await this.gqlClient.appendStreamEvents(batch).catch(() => undefined);
    }
  }

  async finalize(status: "COMPLETE" | "ERROR" = "COMPLETE"): Promise<void> {
    const buf = activeThreadBuffers.get(this.threadId);
    if (buf) {
      buf.status = status;
      buf.updatedAtMs = Date.now();
    }
    await this.flush();
  }

  static async resumeAfterSeq(params: {
    threadId: string;
    afterSeq: number;
    gqlClient?: AuthoringGraphQLDataClient | null;
  }): Promise<{
    threadId: string;
    status: "STREAMING" | "COMPLETE" | "ERROR" | "IDLE";
    lastSeq: number;
    events: AuthoringStreamEventRecord[];
  } | null> {
    const persisted = params.gqlClient
      ? await params.gqlClient.getStreamEvents(params.threadId, params.afterSeq)
      : [];
    // RLS checks the parent even when all of this turn's chunks are still in memory.
    if (persisted === null) return null;
    const mem = activeThreadBuffers.get(params.threadId);
    const bySeq = new Map<number, AuthoringStreamEventRecord>();
    for (const ev of persisted) {
      if (ev.seq > params.afterSeq) {
        bySeq.set(ev.seq, ev);
      }
    }
    for (const ev of mem?.events ?? []) {
      if (ev.seq > params.afterSeq) {
        bySeq.set(ev.seq, ev);
      }
    }

    const events = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
    const lastSeq =
      events.length > 0
        ? events[events.length - 1].seq
        : Math.max(params.afterSeq, (mem?.nextSeq ?? 1) - 1);

    return {
      threadId: params.threadId,
      status: mem?.status ?? (events.length > 0 ? "COMPLETE" : "IDLE"),
      lastSeq,
      events,
    };
  }
}
