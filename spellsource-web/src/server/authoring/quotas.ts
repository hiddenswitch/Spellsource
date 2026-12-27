import { randomUUID } from "crypto";
import type Redis from "ioredis";
import { getOptionalRedisClient } from "../../lib/redis-client";
import { recordOpenAiTokenSpend } from "./openai-credit-metrics";
import { getServerConfig } from "../config";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";

export type QuotaResourceKind = "LLM_STREAM" | "BULK_RECODE" | "ART_JOB";

export type UsageLedgerKind = "LLM_TURN" | "SANDBOX_EXEC" | "ART_GEN";

export interface QuotaLimitsConfig {
  maxConcurrentLlmStreams: number;
  maxConcurrentBulkBatches: number;
  maxConcurrentArtJobs: number;
  maxBulkRowsPerBatch: number;
  maxArtVariationsPerJob: number;
  dailyLlmTurnsLimit: number;
  dailyGpuImagesLimit: number;
  leaseTtlSeconds: number;
}

export const DEFAULT_QUOTA_LIMITS: QuotaLimitsConfig = {
  maxConcurrentLlmStreams: 2,
  maxConcurrentBulkBatches: 1,
  maxConcurrentArtJobs: 2,
  maxBulkRowsPerBatch: 50,
  maxArtVariationsPerJob: 8,
  dailyLlmTurnsLimit: 300,
  dailyGpuImagesLimit: 200,
  leaseTtlSeconds: 180,
};

export class AuthoringQuotaExceededError extends Error {
  public readonly statusCode = 429;
  public readonly resourceKind: QuotaResourceKind;

  constructor(resourceKind: QuotaResourceKind, message: string) {
    super(message);
    this.name = "AuthoringQuotaExceededError";
    this.resourceKind = resourceKind;
  }
}

class CapacityBusy extends AuthoringQuotaExceededError {}

export interface QuotaLease {
  leaseId: string;
  userSub: string;
  kind: QuotaResourceKind;
  release: () => Promise<void>;
}

export interface UsageLedgerEvent {
  userSub: string;
  projectId?: string;
  kind: UsageLedgerKind;
  modelOrQueue: string;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  gpuImages?: number;
  sandboxMs?: number;
  idempotencyKey?: string;
}

/**
 * Redis-backed sliding-window & active-stream concurrency limiter (`ioredis`)
 * with clean in-memory fallback when Redis is unavailable in local dev / unit tests.
 *
 * Enforces:
 * - max 2 simultaneous LLM streams per user
 * - max 1 active bulk-recode batch (<= 50 rows/batch) per user
 * - max 2 concurrent GPU art jobs (<= 8 variations/job) per user
 * Plus `authoring_usage_ledger` recording over GraphQL (and optional Lago metering).
 */
export class AuthoringQuotaManager {
  private readonly limits: QuotaLimitsConfig;
  private redis: Promise<Redis | null> | null = null;
  private redisDisabled = false;
  private readonly memoryLeases = new Map<string, Map<string, number>>();
  private readonly memoryRolling = new Map<string, number[]>();

  constructor(
    limits: Partial<QuotaLimitsConfig> = {},
    options?: { forceInMemory?: boolean; redisClient?: Redis }
  ) {
    this.limits = { ...DEFAULT_QUOTA_LIMITS, ...limits };
    if (options?.forceInMemory) {
      this.redisDisabled = true;
    } else if (options?.redisClient) {
      this.redis = Promise.resolve(options.redisClient);
    }
  }

  private async getRedis(): Promise<Redis | null> {
    if (this.redisDisabled) return null;
    if (this.redis) return this.redis;
    const client = getOptionalRedisClient("quota");
    if (!client) {
      this.redisDisabled = true;
      return null;
    }
    if (client.status === "ready" || client.status === "connecting" || client.status === "connect") {
      this.redis = Promise.resolve(client);
      return this.redis;
    }
    this.redis = client.connect().then(
      () => client,
      () => {
        client.disconnect();
        this.redisDisabled = true;
        return null;
      }
    );
    return this.redis;
  }

  private maxConcurrencyFor(kind: QuotaResourceKind): number {
    switch (kind) {
      case "LLM_STREAM":
        return this.limits.maxConcurrentLlmStreams;
      case "BULK_RECODE":
        return this.limits.maxConcurrentBulkBatches;
      case "ART_JOB":
        return this.limits.maxConcurrentArtJobs;
    }
  }

  // Serialize admission per artist, not execution. Only the head checks Redis,
  // which still atomically enforces capacity and billing across web replicas.
  private readonly artTails = new Map<string, Promise<void>>();
  private readonly wakeArt = new Map<string, () => void>();

  async acquireLease(userSub: string, kind: QuotaResourceKind, units = 1, keepAlive = false,
    signal?: AbortSignal): Promise<QuotaLease> {
    if (kind !== "ART_JOB" || this.limits.maxConcurrentArtJobs <= 0)
      return this.reserve(userSub, kind, units, keepAlive);
    signal?.throwIfAborted();
    const previous = this.artTails.get(userSub);
    let unblock!: () => void;
    const turn = new Promise<void>(resolve => { unblock = resolve; });
    const tail = previous ? previous.then(() => turn) : turn;
    this.artTails.set(userSub, tail);
    try {
      if (previous) await this.waitForArt(previous, signal);
      for (;;) {
        signal?.throwIfAborted();
        try {
          const lease = await this.reserve(userSub, kind, units, keepAlive);
          if (signal?.aborted) {
            await lease.release();
            signal.throwIfAborted();
          }
          return {...lease, release: async () => {
            await lease.release();
            this.wakeArt.get(userSub)?.();
          }};
        } catch (error) {
          if (!(error instanceof CapacityBusy)) throw error;
        }
        // A local release wakes us immediately. Also retry after a remote release or TTL expiry.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const capacity = new Promise<void>(resolve => {
          this.wakeArt.set(userSub, resolve);
          timer = setTimeout(resolve, 500);
        });
        try { await this.waitForArt(capacity, signal); }
        finally { clearTimeout(timer); this.wakeArt.delete(userSub); }
      }
    } finally {
      unblock();
      void tail.then(() => { if (this.artTails.get(userSub) === tail) this.artTails.delete(userSub); });
    }
  }

  private async waitForArt(ready: Promise<void>, signal?: AbortSignal) {
    if (!signal) return ready;
    signal.throwIfAborted();
    let onAbort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, {once:true});
    });
    try { await Promise.race([ready, cancelled]); }
    finally { signal.removeEventListener("abort", onAbort); }
  }

  private async reserve(
    userSub: string,
    kind: QuotaResourceKind,
    units = 1,
    keepAlive = false
  ): Promise<QuotaLease> {
    if (!userSub) {
      throw new AuthoringQuotaExceededError(kind, "Authenticated userSub required for quota lease.");
    }

    if (kind === "BULK_RECODE" && units > this.limits.maxBulkRowsPerBatch) {
      throw new AuthoringQuotaExceededError(
        kind,
        `Bulk recode batch size (${units}) exceeds maximum of ${this.limits.maxBulkRowsPerBatch} rows.`
      );
    }

    if (kind === "ART_JOB" && units > this.limits.maxArtVariationsPerJob) {
      throw new AuthoringQuotaExceededError(
        kind,
        `Art variation count (${units}) exceeds maximum of ${this.limits.maxArtVariationsPerJob} per job.`
      );
    }

    const maxConcurrent = this.maxConcurrencyFor(kind);
    const leaseId = randomUUID();
    const nowMs = Date.now();
    const ttlMs = this.limits.leaseTtlSeconds * 1000;
    const activeSetKey = `spellsource:quota:active:${kind}:${userSub}`;
    const rollingKey = `spellsource:quota:daily:${kind}:${userSub}`;
    const dayWindowMs = 24 * 60 * 60 * 1000;
    const dailyCap =
      kind === "ART_JOB" ? this.limits.dailyGpuImagesLimit : this.limits.dailyLlmTurnsLimit;

    function createLease(renew: () => Promise<unknown>, remove: () => Promise<unknown>): QuotaLease {
      const timer = keepAlive ? setInterval(() => {
        void renew().catch(() => undefined);
      }, Math.max(1, Math.floor(ttlMs / 3))) : undefined;
      timer?.unref?.();
      let released = false;
      return {
        leaseId, userSub, kind,
        release: async () => {
          if (released) return;
          released = true;
          clearInterval(timer);
          await remove();
        },
      };
    }

    const redis = await this.getRedis();
    if (redis) {
      // Check both limits and reserve capacity before the next caller can observe it.
      const [activeCount, dailyUsed] = await redis.eval(`
        local now, ttl, window = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
        local maxActive, dailyCap, units = tonumber(ARGV[4]), tonumber(ARGV[5]), tonumber(ARGV[6])
        local lease = ARGV[7]
        redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
        redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now - window)
        local active, used = redis.call('ZCARD', KEYS[1]), redis.call('ZCARD', KEYS[2])
        if active < maxActive and used + units <= dailyCap then
          redis.call('ZADD', KEYS[1], now + ttl, lease)
          redis.call('PEXPIRE', KEYS[1], ttl * 2)
          for i = 1, units do
            redis.call('ZADD', KEYS[2], now, lease .. ':' .. i)
          end
          redis.call('PEXPIRE', KEYS[2], window)
        end
        return {active, used}
      `, 2, activeSetKey, rollingKey, nowMs, ttlMs, dayWindowMs, maxConcurrent, dailyCap, units, leaseId) as [number, number];
      if (activeCount >= maxConcurrent) {
        throw new CapacityBusy(kind, `Too many concurrent ${kind} operations (${activeCount}/${maxConcurrent} active).`);
      }
      if (dailyUsed + units > dailyCap) {
        throw new AuthoringQuotaExceededError(kind, `24h rolling quota exceeded for ${kind} (${dailyUsed}/${dailyCap}).`);
      }

      return createLease(
        () => redis.multi().zadd(activeSetKey, "XX", Date.now() + ttlMs, leaseId).pexpire(activeSetKey, ttlMs * 2).exec(),
        () => redis.zrem(activeSetKey, leaseId).catch(() => undefined)
      );
    }

    // Clean deterministic in-memory sliding window + concurrency store
    let activeMap = this.memoryLeases.get(activeSetKey);
    if (!activeMap) {
      activeMap = new Map();
      this.memoryLeases.set(activeSetKey, activeMap);
    }
    for (const [id, expiresAt] of activeMap.entries()) {
      if (expiresAt <= nowMs) {
        activeMap.delete(id);
      }
    }
    if (activeMap.size >= maxConcurrent) {
      throw new CapacityBusy(
        kind,
        `Too many concurrent ${kind} operations (${activeMap.size}/${maxConcurrent} active).`
      );
    }

    const windowEntries = (this.memoryRolling.get(rollingKey) ?? []).filter(
      (ts) => ts > nowMs - dayWindowMs
    );
    if (windowEntries.length + units > dailyCap) {
      throw new AuthoringQuotaExceededError(
        kind,
        `24h rolling quota exceeded for ${kind} (${windowEntries.length}/${dailyCap}).`
      );
    }
    for (let i = 0; i < units; i++) {
      windowEntries.push(nowMs);
    }
    this.memoryRolling.set(rollingKey, windowEntries);
    activeMap.set(leaseId, nowMs + ttlMs);

    return createLease(
      async () => { if (activeMap.has(leaseId)) activeMap.set(leaseId, Date.now() + ttlMs); },
      async () => activeMap.delete(leaseId)
    );
  }

  async recordUsage(
    gqlClient: AuthoringGraphQLDataClient | null,
    event: UsageLedgerEvent
  ): Promise<void> {
    const idempotencyKey = event.idempotencyKey ?? randomUUID();
    if (gqlClient) {
      await gqlClient
        .recordUsageLedger({
          ...event,
          idempotencyKey,
        })
        .catch((err) => {
          console.warn("Non-fatal: failed to record usage ledger over GraphQL:", err);
        });
    }

    if (event.kind === "LLM_TURN") {
      await recordOpenAiTokenSpend(
        event.modelOrQueue,
        event.promptTokens ?? 0,
        event.cachedTokens ?? 0,
        event.completionTokens ?? 0,
      );
    }

    const { lagoApiUrl, lagoApiKey } = getServerConfig().authoring.billing;
    if (lagoApiUrl && lagoApiKey) {
      await fetch(`${lagoApiUrl.replace(/\/+$/, "")}/api/v1/events`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${lagoApiKey}`,
        },
        body: JSON.stringify({
          event: {
            transaction_id: idempotencyKey,
            external_subscription_id: event.userSub,
            code: `spellsource_${event.kind.toLowerCase()}`,
            timestamp: Math.floor(Date.now() / 1000),
            properties: {
              model_or_queue: event.modelOrQueue,
              prompt_tokens: event.promptTokens ?? 0,
              completion_tokens: event.completionTokens ?? 0,
              cached_tokens: event.cachedTokens ?? 0,
              gpu_images: event.gpuImages ?? 0,
              sandbox_ms: event.sandboxMs ?? 0,
            },
          },
        }),
      }).catch(() => undefined);
    }
  }
}

let defaultQuotaManager: AuthoringQuotaManager | null = null;

export function getAuthoringQuotaManager(): AuthoringQuotaManager {
  if (!defaultQuotaManager) {
    defaultQuotaManager = new AuthoringQuotaManager();
  }
  return defaultQuotaManager;
}
