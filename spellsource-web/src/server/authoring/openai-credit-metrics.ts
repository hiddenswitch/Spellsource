import { getOptionalRedisClient } from "../../lib/redis-client";

const REDIS_PREFIX = "spellsource:openai_credit:";
const DEFAULT_BUDGET_USD = 500;

// Approximate USD per 1M tokens (uncached input, cached input, output).
// Override exact baseline via OPENAI_CREDIT_BASELINE_USD or provide OPENAI_ADMIN_KEY
// for authoritative /v1/organization/costs polling.
const MODEL_RATES_PER_M: Record<string, { input: number; cachedInput: number; output: number }> = {
  "gpt-6.2-sol": { input: 2.0, cachedInput: 0.2, output: 8.0 },
  "gpt-6.3-astra": { input: 5.0, cachedInput: 0.5, output: 15.0 },
  "gpt-4.1": { input: 2.0, cachedInput: 0.5, output: 8.0 },
};
const DEFAULT_RATE_PER_M = { input: 2.0, cachedInput: 0.2, output: 8.0 };

const inMemory = {
  spendUsd: 0,
  promptUncachedTokens: 0,
  promptCachedTokens: 0,
  completionTokens: 0,
  quotaErrors: new Map<string, number>([
    ["api_key_spend_limit_exceeded", 0],
    ["insufficient_quota", 0],
    ["rate_limit", 0],
  ]),
};

let adminCostCache: { fetchedAt: number; spentUsd: number } | null = null;

function parseNumberEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function estimateOpenAiTurnCostUsd(
  modelId: string,
  promptTokens: number,
  cachedTokens: number,
  completionTokens: number,
): number {
  const key = modelId.trim().toLowerCase();
  const rate = MODEL_RATES_PER_M[key] ?? DEFAULT_RATE_PER_M;
  const safePrompt = Math.max(0, promptTokens);
  const safeCached = Math.min(safePrompt, Math.max(0, cachedTokens));
  const uncached = safePrompt - safeCached;
  const safeCompletion = Math.max(0, completionTokens);
  return (
    (uncached * rate.input + safeCached * rate.cachedInput + safeCompletion * rate.output) /
    1_000_000
  );
}

export async function recordOpenAiTokenSpend(
  modelId: string,
  promptTokens = 0,
  cachedTokens = 0,
  completionTokens = 0,
): Promise<void> {
  const safePrompt = Math.max(0, Math.round(promptTokens));
  const safeCached = Math.min(safePrompt, Math.max(0, Math.round(cachedTokens)));
  const uncached = safePrompt - safeCached;
  const safeCompletion = Math.max(0, Math.round(completionTokens));
  const costUsd = estimateOpenAiTurnCostUsd(modelId, safePrompt, safeCached, safeCompletion);

  inMemory.spendUsd += costUsd;
  inMemory.promptUncachedTokens += uncached;
  inMemory.promptCachedTokens += safeCached;
  inMemory.completionTokens += safeCompletion;

  const redis = getOptionalRedisClient();
  if (!redis) return;
  try {
    if (redis.status === "wait") await redis.connect();
    const pipe = redis.pipeline();
    if (costUsd > 0) pipe.incrbyfloat(`${REDIS_PREFIX}spend_usd`, costUsd);
    if (uncached > 0) pipe.incrby(`${REDIS_PREFIX}prompt_uncached_tokens`, uncached);
    if (safeCached > 0) pipe.incrby(`${REDIS_PREFIX}prompt_cached_tokens`, safeCached);
    if (safeCompletion > 0) pipe.incrby(`${REDIS_PREFIX}completion_tokens`, safeCompletion);
    await pipe.exec();
  } catch {
    // Non-fatal: in-memory counters still preserve current pod's accounting.
  }
}

export function classifyOpenAiQuotaError(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const err = error as Record<string, unknown>;
  const status = typeof err.statusCode === "number" ? err.statusCode : undefined;
  const responseBody = typeof err.responseBody === "string" ? err.responseBody : "";
  const message = typeof err.message === "string" ? err.message : "";
  const combined = `${message} ${responseBody}`.toLowerCase();

  if (combined.includes("api_key_spend_limit_exceeded") || combined.includes("spend limit")) {
    return "api_key_spend_limit_exceeded";
  }
  if (combined.includes("insufficient_quota")) {
    return "insufficient_quota";
  }
  if (status === 429) {
    return "rate_limit";
  }
  return null;
}

export async function recordOpenAiQuotaError(error: unknown): Promise<void> {
  const code = classifyOpenAiQuotaError(error);
  if (!code) return;

  inMemory.quotaErrors.set(code, (inMemory.quotaErrors.get(code) ?? 0) + 1);

  const redis = getOptionalRedisClient();
  if (!redis) return;
  try {
    if (redis.status === "wait") await redis.connect();
    await redis.incr(`${REDIS_PREFIX}quota_errors:${code}`);
  } catch {
    // Non-fatal
  }
}

async function fetchOpenAiAdminSpendUsd(): Promise<number | null> {
  const adminKey = process.env.OPENAI_ADMIN_KEY?.trim();
  if (!adminKey) return null;
  const now = Date.now();
  if (adminCostCache && now - adminCostCache.fetchedAt < 5 * 60_000) {
    return adminCostCache.spentUsd;
  }
  try {
    const startUnix = Math.floor(
      Date.parse(process.env.OPENAI_CREDIT_START_ISO?.trim() || "2026-12-01T00:00:00Z") / 1000,
    );
    const url = `https://api.openai.com/v1/organization/costs?start_time=${startUnix}&bucket_width=1d&limit=180`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${adminKey}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      data?: Array<{ results?: Array<{ amount?: { value?: number } }> }>;
    };
    let total = 0;
    for (const bucket of body.data ?? []) {
      for (const r of bucket.results ?? []) {
        if (typeof r.amount?.value === "number") total += r.amount.value;
      }
    }
    adminCostCache = { fetchedAt: now, spentUsd: total };
    return total;
  } catch {
    return null;
  }
}

export async function renderOpenAiCreditPrometheusMetrics(): Promise<string> {
  const budgetUsd = Math.max(0.01, parseNumberEnv("OPENAI_CREDIT_BUDGET_USD", DEFAULT_BUDGET_USD));
  const baselineUsd = parseNumberEnv("OPENAI_CREDIT_BASELINE_USD", 0);

  let ledgerSpendUsd = inMemory.spendUsd;
  let promptUncached = inMemory.promptUncachedTokens;
  let promptCached = inMemory.promptCachedTokens;
  let completion = inMemory.completionTokens;
  const quotaErrors: Record<string, number> = {
    api_key_spend_limit_exceeded: inMemory.quotaErrors.get("api_key_spend_limit_exceeded") ?? 0,
    insufficient_quota: inMemory.quotaErrors.get("insufficient_quota") ?? 0,
    rate_limit: inMemory.quotaErrors.get("rate_limit") ?? 0,
  };

  const redis = getOptionalRedisClient();
  if (redis) {
    try {
      if (redis.status === "wait") await redis.connect();
      const values = await redis.mget(
        `${REDIS_PREFIX}spend_usd`,
        `${REDIS_PREFIX}prompt_uncached_tokens`,
        `${REDIS_PREFIX}prompt_cached_tokens`,
        `${REDIS_PREFIX}completion_tokens`,
        `${REDIS_PREFIX}quota_errors:api_key_spend_limit_exceeded`,
        `${REDIS_PREFIX}quota_errors:insufficient_quota`,
        `${REDIS_PREFIX}quota_errors:rate_limit`,
      );
      if (values[0] !== null) ledgerSpendUsd = Math.max(ledgerSpendUsd, Number(values[0]) || 0);
      if (values[1] !== null) promptUncached = Math.max(promptUncached, Number(values[1]) || 0);
      if (values[2] !== null) promptCached = Math.max(promptCached, Number(values[2]) || 0);
      if (values[3] !== null) completion = Math.max(completion, Number(values[3]) || 0);
      if (values[4] !== null) quotaErrors.api_key_spend_limit_exceeded = Math.max(quotaErrors.api_key_spend_limit_exceeded, Number(values[4]) || 0);
      if (values[5] !== null) quotaErrors.insufficient_quota = Math.max(quotaErrors.insufficient_quota, Number(values[5]) || 0);
      if (values[6] !== null) quotaErrors.rate_limit = Math.max(quotaErrors.rate_limit, Number(values[6]) || 0);
    } catch {
      // Fall back to in-memory metrics
    }
  }

  const adminSpend = await fetchOpenAiAdminSpendUsd();
  const source = adminSpend !== null ? "openai_api" : "ledger";
  const spentUsd = adminSpend !== null ? adminSpend : baselineUsd + ledgerSpendUsd;
  const remainingUsd = Math.max(0, budgetUsd - spentUsd);
  const remainingRatio = Math.max(0, Math.min(1, remainingUsd / budgetUsd));

  const lines = [
    "# HELP spellsource_openai_credit_budget_usd Configured OpenAI API key credit budget in USD.",
    "# TYPE spellsource_openai_credit_budget_usd gauge",
    `spellsource_openai_credit_budget_usd ${budgetUsd.toFixed(4)}`,
    "# HELP spellsource_openai_credit_spent_usd Estimated or reported OpenAI API credit spent in USD.",
    "# TYPE spellsource_openai_credit_spent_usd gauge",
    `spellsource_openai_credit_spent_usd{source="${source}"} ${spentUsd.toFixed(4)}`,
    "# HELP spellsource_openai_credit_remaining_usd Remaining OpenAI API credit in USD.",
    "# TYPE spellsource_openai_credit_remaining_usd gauge",
    `spellsource_openai_credit_remaining_usd ${remainingUsd.toFixed(4)}`,
    "# HELP spellsource_openai_credit_remaining_ratio Fraction of OpenAI API credit remaining (0.0 to 1.0).",
    "# TYPE spellsource_openai_credit_remaining_ratio gauge",
    `spellsource_openai_credit_remaining_ratio ${remainingRatio.toFixed(6)}`,
    "# HELP spellsource_openai_tokens_total Total OpenAI tokens recorded by Spellsource authoring.",
    "# TYPE spellsource_openai_tokens_total counter",
    `spellsource_openai_tokens_total{type="prompt_uncached"} ${promptUncached}`,
    `spellsource_openai_tokens_total{type="prompt_cached"} ${promptCached}`,
    `spellsource_openai_tokens_total{type="completion"} ${completion}`,
    "# HELP spellsource_openai_quota_errors_total Total OpenAI 429 quota or spend-limit errors observed.",
    "# TYPE spellsource_openai_quota_errors_total counter",
    `spellsource_openai_quota_errors_total{code="api_key_spend_limit_exceeded"} ${quotaErrors.api_key_spend_limit_exceeded}`,
    `spellsource_openai_quota_errors_total{code="insufficient_quota"} ${quotaErrors.insufficient_quota}`,
    `spellsource_openai_quota_errors_total{code="rate_limit"} ${quotaErrors.rate_limit}`,
    "",
  ];
  return lines.join("\n");
}
