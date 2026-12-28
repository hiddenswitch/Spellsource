import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { assertServerOnlyBundle, getServerConfig } from "../config";
import { readAuthoringConfigOverride } from "./runtime-config";

export type AuthoringProviderKind = "openai" | "openai-compatible";

export interface AuthoringModelChoice {
  id: string;
  label: string;
  provider: AuthoringProviderKind;
  providerId: string;
  modelId: string;
  /** OpenAI-compatible base URL including `/v1` (required for `openai-compatible`, optional for `openai`). */
  baseURL?: string;
  /** Name of the server-side env var holding the API key (default: `OPENAI_API_KEY`). Never exposed to clients. */
  apiKeyEnvVar?: string;
  /** Advisory backend context window in tokens (e.g. 262144 or 128000). */
  contextTokens?: number;
}

/** Public client-safe descriptor with zero credentials or secret env var names. */
export interface PublicModelDescriptor {
  id: string;
  label: string;
  provider: AuthoringProviderKind;
  modelId: string;
  contextTokens: number;
  selfHosted: boolean;
}

export const FALLBACK_CONTEXT_TOKENS = 400_000;

export function buildPromptCacheProviderOptions(
  namespace: "spellsource-authoring" | "spellsource-bulk-recode",
  projectId: string
): { openai: { promptCacheKey: string } } {
  return {
    openai: {
      promptCacheKey: `${namespace}:${projectId}`,
    },
  };
}

export function extractCacheReadTokens(usage: unknown): number {
  if (!usage || typeof usage !== "object") return 0;
  const u = usage as {
    inputTokenDetails?: { cacheReadTokens?: number };
    inputTokens?: number | { cacheRead?: number };
    cachedInputTokens?: number;
    raw?: { prompt_tokens_details?: { cached_tokens?: number } };
  };
  if (typeof u.inputTokenDetails?.cacheReadTokens === "number") {
    return u.inputTokenDetails.cacheReadTokens;
  }
  if (u.inputTokens && typeof u.inputTokens === "object" && typeof u.inputTokens.cacheRead === "number") {
    return u.inputTokens.cacheRead;
  }
  if (typeof u.cachedInputTokens === "number") {
    return u.cachedInputTokens;
  }
  if (typeof u.raw?.prompt_tokens_details?.cached_tokens === "number") {
    return u.raw.prompt_tokens_details.cached_tokens;
  }
  return 0;
}

export function healthUrlFor(modelBaseUrl: string): string {
  return `${modelBaseUrl.replace(/\/v1\/?$/, "")}/health`;
}

export interface ModelHealthTrackerOptions {
  intervalMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  log?: Pick<Console, "info" | "warn">;
}

function describeFailure(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    return cause instanceof Error ? `${error.message}: ${cause.message}` : error.message;
  }
  return String(error);
}

/**
 * Liveness gate for self-hosted `openai-compatible` backends (e.g. vLLM DeepSeek-V4 / Qwen on
 * `appmana-cluster-03`, `#1974`), modeled on `demos-hilton/mastra/src/mastra/model-health.ts`.
 */
export class ModelHealthTracker {
  private readonly urls: string[];
  private readonly intervalMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly log: Pick<Console, "info" | "warn">;
  private readonly healthy = new Map<string, boolean>();
  private timer: NodeJS.Timeout | undefined;

  constructor(urls: string[], options: ModelHealthTrackerOptions = {}) {
    this.urls = Array.from(new Set(urls.filter(Boolean)));
    this.intervalMs = options.intervalMs ?? 10_000;
    this.timeoutMs = options.timeoutMs ?? 2_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.log = options.log ?? console;
  }

  async checkAll(): Promise<void> {
    await Promise.all(
      this.urls.map(async (url) => {
        try {
          const response = await this.fetchImpl(healthUrlFor(url), {
            signal: AbortSignal.timeout(this.timeoutMs),
          });
          this.record(url, response.ok, `HTTP ${response.status}`);
        } catch (error) {
          this.record(url, false, describeFailure(error));
        }
      })
    );
  }

  private record(url: string, isHealthy: boolean, failure: string): void {
    const previous = this.healthy.get(url);
    this.healthy.set(url, isHealthy);
    if (previous === isHealthy) return;
    if (!isHealthy) {
      this.log.warn(
        `authoring model backend ${healthUrlFor(url)} is unreachable (${failure}); ` +
          "falling back to next healthy model until it recovers"
      );
    } else if (previous === false) {
      this.log.info(`authoring model backend ${healthUrlFor(url)} is reachable again`);
    }
  }

  ensurePolling(): void {
    if (this.timer || this.urls.length === 0) return;
    void this.checkAll();
    this.timer = setInterval(() => void this.checkAll(), this.intervalMs);
    this.timer.unref?.();
  }

  stopPolling(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  snapshot(): { url: string; healthy: boolean | undefined }[] {
    return this.urls.map((url) => ({ url, healthy: this.healthy.get(url) }));
  }

  /**
   * Hosted OpenAI entries (no self-hosted `baseURL`) or unprobed backends count as healthy (fail open).
   * When every configured backend is marked down, returns the full list so real errors surface.
   */
  filterHealthy<T extends { baseURL?: string; provider?: AuthoringProviderKind }>(models: T[]): T[] {
    const alive = models.filter((m) => {
      if (!m.baseURL || m.provider === "openai") {
        return true;
      }
      return this.healthy.get(m.baseURL) !== false;
    });
    return alive.length > 0 ? alive : models;
  }
}

/**
 * Parses `AUTHORING_MODELS_JSON` (declarative model list modeled on `MASTRA_MODELS`).
 * Defaults to OpenAI (`@ai-sdk/openai`) authenticated strictly server-side via
 * `Secret/spellsource-llm-credentials` (`process.env.OPENAI_API_KEY`).
 *
 * Example zero-code switch to self-hosted vLLM (`#1974`):
 *   AUTHORING_MODELS_JSON='[{"id":"deepseek-v4","label":"DeepSeek V4 (vLLM)","provider":"openai-compatible","providerId":"vllm","modelId":"deepseek-v4","baseURL":"http://vllm-deepseek-v4-api.inference.svc.cluster.local:8080/v1","contextTokens":131072}]'
 */
export function parseAuthoringModelChoices(
  env: Record<string, string | undefined> = process.env
): AuthoringModelChoice[] {
  // Hard guard against accidental NEXT_PUBLIC_* credential exposure
  if (env.NEXT_PUBLIC_OPENAI_API_KEY) {
    throw new Error(
      "SECURITY VIOLATION: NEXT_PUBLIC_OPENAI_API_KEY must NEVER be set. " +
        "Mount OPENAI_API_KEY exclusively server-side from Secret/spellsource-llm-credentials."
    );
  }

  const fileOverride = readAuthoringConfigOverride("models.json", env);
  const raw = fileOverride?.content.trim() || env.AUTHORING_MODELS_JSON?.trim();
  if (!raw) {
    const defaultModelId = (env.AUTHORING_OPENAI_MODEL ?? "gpt-6.2-sol").trim() || "gpt-6.2-sol";
    return [
      {
        id: "openai-default",
        label: `OpenAI (${defaultModelId})`,
        provider: "openai",
        providerId: "openai",
        modelId: defaultModelId,
        apiKeyEnvVar: "OPENAI_API_KEY",
        contextTokens: 400_000,
      },
    ];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`AUTHORING_MODELS_JSON is not valid JSON: ${(error as Error).message}`);
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("AUTHORING_MODELS_JSON must be a non-empty JSON array of model choices.");
  }

  return parsed.map((entry, index) => {
    const where = `AUTHORING_MODELS_JSON[${index}]`;
    if (typeof entry !== "object" || entry === null) {
      throw new Error(`${where} must be an object.`);
    }
    const obj = entry as Record<string, unknown>;

    // Forbid embedding raw apiKey inside AUTHORING_MODELS_JSON config strings
    if ("apiKey" in obj && typeof obj.apiKey === "string" && obj.apiKey.trim().length > 0) {
      throw new Error(
        `${where}.apiKey is forbidden in JSON config; reference a server-side Secret env var via apiKeyEnvVar.`
      );
    }

    for (const field of ["id", "label", "modelId"] as const) {
      if (typeof obj[field] !== "string" || (obj[field] as string).trim().length === 0) {
        throw new Error(`${where}.${field} must be a non-empty string.`);
      }
    }

    const providerRaw = (obj.provider ?? "openai-compatible") as string;
    if (providerRaw !== "openai" && providerRaw !== "openai-compatible") {
      throw new Error(`${where}.provider must be "openai" or "openai-compatible".`);
    }

    const baseURLRaw =
      typeof obj.baseURL === "string"
        ? obj.baseURL.trim()
        : typeof obj.url === "string"
        ? obj.url.trim()
        : undefined;

    if (providerRaw === "openai-compatible") {
      if (!baseURLRaw) {
        throw new Error(`${where}.baseURL (or url) is required when provider is "openai-compatible".`);
      }
    }

    if (baseURLRaw) {
      try {
        new URL(baseURLRaw);
      } catch {
        throw new Error(`${where}.baseURL is not a valid URL: ${baseURLRaw}`);
      }
    }

    let contextTokens: number | undefined;
    if (obj.contextTokens !== undefined) {
      if (
        typeof obj.contextTokens !== "number" ||
        !Number.isInteger(obj.contextTokens) ||
        obj.contextTokens <= 0
      ) {
        throw new Error(`${where}.contextTokens must be a positive integer when set.`);
      }
      contextTokens = obj.contextTokens;
    }

    const providerId =
      typeof obj.providerId === "string" && obj.providerId.trim().length > 0
        ? obj.providerId.trim()
        : providerRaw;

    const apiKeyEnvVar =
      typeof obj.apiKeyEnvVar === "string" && obj.apiKeyEnvVar.trim().length > 0
        ? obj.apiKeyEnvVar.trim()
        : providerRaw === "openai"
        ? "OPENAI_API_KEY"
        : "VLLM_API_KEY";

    return {
      id: (obj.id as string).trim(),
      label: (obj.label as string).trim(),
      provider: providerRaw,
      providerId,
      modelId: (obj.modelId as string).trim(),
      ...(baseURLRaw ? { baseURL: baseURLRaw } : {}),
      apiKeyEnvVar,
      ...(contextTokens !== undefined ? { contextTokens } : {}),
    };
  });
}

export function toPublicModelDescriptor(choice: AuthoringModelChoice): PublicModelDescriptor {
  return {
    id: choice.id,
    label: choice.label,
    provider: choice.provider,
    modelId: choice.modelId,
    contextTokens: choice.contextTokens ?? FALLBACK_CONTEXT_TOKENS,
    selfHosted: choice.provider === "openai-compatible",
  };
}

export class AuthoringModelRegistry {
  public readonly choices: AuthoringModelChoice[];
  public readonly healthTracker: ModelHealthTracker;
  private readonly env: Record<string, string | undefined>;

  constructor(
    env: Record<string, string | undefined> = process.env,
    healthOptions?: ModelHealthTrackerOptions
  ) {
    if (typeof window !== "undefined") {
      throw new Error("AuthoringModelRegistry is strictly server-only and cannot run in browser bundles.");
    }
    assertServerOnlyBundle();
    this.env = env;
    this.choices = parseAuthoringModelChoices(env);
    const selfHostedUrls = this.choices
      .filter((c) => c.provider === "openai-compatible" && Boolean(c.baseURL))
      .map((c) => c.baseURL!);
    this.healthTracker = new ModelHealthTracker(selfHostedUrls, healthOptions);
  }

  listPublicModels(): PublicModelDescriptor[] {
    return this.choices.map(toPublicModelDescriptor);
  }

  healthyChoices(): AuthoringModelChoice[] {
    this.healthTracker.ensurePolling();
    return this.healthTracker.filterHealthy(this.choices);
  }

  resolveModel(requestedModelId?: string): {
    choice: AuthoringModelChoice;
    model: LanguageModel;
    publicDescriptor: PublicModelDescriptor;
  } {
    const healthy = this.healthyChoices();
    const choice =
      (requestedModelId
        ? healthy.find((c) => c.id === requestedModelId || c.modelId === requestedModelId) ??
          this.choices.find((c) => c.id === requestedModelId || c.modelId === requestedModelId)
        : undefined) ?? healthy[0];

    if (!choice) {
      throw new Error("No authoring LLM model choices configured.");
    }

    const keyVar = choice.apiKeyEnvVar ?? "OPENAI_API_KEY";
    const apiKey = this.env[keyVar]?.trim();

    if (choice.provider === "openai") {
      if (!apiKey) {
        throw new Error(
          `Missing server-side ${keyVar} (expected from Secret/spellsource-llm-credentials).`
        );
      }
      const openaiProvider = createOpenAI({
        apiKey,
        ...(choice.baseURL ? { baseURL: choice.baseURL } : {}),
      });
      return {
        choice,
        model: openaiProvider(choice.modelId),
        publicDescriptor: toPublicModelDescriptor(choice),
      };
    }

    // Self-hosted OpenAI-compatible backend (e.g. vLLM DeepSeek-V4 / Qwen-VL on cluster GPUs)
    const compatProvider = createOpenAICompatible({
      name: choice.providerId,
      baseURL: choice.baseURL!,
      apiKey: apiKey || "cluster-internal",
      includeUsage: true,
      supportsStructuredOutputs: true,
      supportsMultiPartToolContent: true,
    });

    return {
      choice,
      model: compatProvider.chatModel(choice.modelId),
      publicDescriptor: toPublicModelDescriptor(choice),
    };
  }
}

let defaultRegistry: AuthoringModelRegistry | null = null;
let defaultRegistryKey = "";

export function resetAuthoringModelRegistryForTests(): void {
  defaultRegistry?.healthTracker.stopPolling();
  defaultRegistry = null;
  defaultRegistryKey = "";
}

export function getAuthoringModelRegistry(
  env: Record<string, string | undefined> = process.env
): AuthoringModelRegistry {
  const { models } = getServerConfig(env).authoring;
  const fileOverride = readAuthoringConfigOverride("models.json", env);
  const cacheKey = `${fileOverride?.mtimeMs ?? ""}\0${fileOverride?.content ?? ""}\0${models.modelsJson}\0${models.defaultOpenAiModel}`;
  if (!defaultRegistry || defaultRegistryKey !== cacheKey || env !== process.env) {
    if (env !== process.env) {
      return new AuthoringModelRegistry(env);
    }
    defaultRegistry?.healthTracker.stopPolling();
    defaultRegistry = new AuthoringModelRegistry(env);
    defaultRegistryKey = cacheKey;
  }
  return defaultRegistry;
}
