/**
 * @jest-environment node
 */
import {
  AuthoringModelRegistry,
  healthUrlFor,
  parseAuthoringModelChoices,
} from "../../server/authoring/model-registry";

describe("AuthoringModelRegistry OpenAI default & self-hosted vLLM switching", () => {
  test("defaults to OpenAI using server-side OPENAI_API_KEY with zero client-side key leakage", () => {
    const fakeEnv = {
      OPENAI_API_KEY: "test-ephemeral-server-only-token",
      AUTHORING_OPENAI_MODEL: "gpt-4.1",
    };

    const registry = new AuthoringModelRegistry(fakeEnv);
    const publicModels = registry.listPublicModels();

    expect(publicModels).toEqual([
      {
        id: "openai-default",
        label: "OpenAI (gpt-4.1)",
        provider: "openai",
        modelId: "gpt-4.1",
        contextTokens: 128_000,
        selfHosted: false,
      },
    ]);

    // Guarantee zero secret leakage in serialized public descriptor
    const serialized = JSON.stringify(publicModels);
    expect(serialized).not.toContain("test-ephemeral-server-only-token");
    expect(serialized).not.toContain("OPENAI_API_KEY");
    expect(serialized).not.toContain("apiKey");

    const resolved = registry.resolveModel();
    expect(resolved.choice.provider).toBe("openai");
    expect(typeof resolved.model === "object" && resolved.model.modelId).toBe("gpt-4.1");
  });

  test("switches cleanly to self-hosted openai-compatible vLLM (#1974) and filters dead backends via ModelHealthTracker", async () => {
    const vllmPrimaryUrl = "http://vllm-deepseek-v4-api.inference.svc.cluster.local:8080/v1";
    const vllmSecondaryUrl = "http://llama-qwen38-mtp.inference.svc.cluster.local:8080/v1";

    expect(healthUrlFor(vllmPrimaryUrl)).toBe(
      "http://vllm-deepseek-v4-api.inference.svc.cluster.local:8080/health"
    );

    const mockFetch = jest.fn(async (url: RequestInfo | URL) => {
      const str = String(url);
      if (str.includes("vllm-deepseek-v4-api")) {
        return { ok: false, status: 503 } as Response;
      }
      return { ok: true, status: 200 } as Response;
    });

    const silentLog = { info: jest.fn(), warn: jest.fn() };

    const registry = new AuthoringModelRegistry(
      {
        AUTHORING_MODELS_JSON: JSON.stringify([
          {
            id: "deepseek-v4",
            label: "DeepSeek V4 (Cluster vLLM)",
            provider: "openai-compatible",
            providerId: "vllm-deepseek",
            modelId: "deepseek-v4",
            baseURL: vllmPrimaryUrl,
            contextTokens: 131072,
          },
          {
            id: "qwen38-mtp",
            label: "Qwen 3.8 MTP (Cluster llama.cpp)",
            provider: "openai-compatible",
            providerId: "llama-qwen",
            modelId: "qwen38-mtp",
            baseURL: vllmSecondaryUrl,
            contextTokens: 262144,
          },
        ]),
      },
      { fetchImpl: mockFetch as unknown as typeof fetch, log: silentLog }
    );

    await registry.healthTracker.checkAll();
    registry.healthTracker.stopPolling();

    // Primary vLLM returned 503 -> ModelHealthTracker drops it and selects healthy Qwen 3.8 MTP!
    const resolved = registry.resolveModel();
    expect(resolved.choice.id).toBe("qwen38-mtp");
    expect(resolved.publicDescriptor.selfHosted).toBe(true);
    expect(resolved.publicDescriptor.contextTokens).toBe(262144);

    // Explicit modelId selection still resolves openai-compatible chat model cleanly
    const explicit = registry.resolveModel("deepseek-v4");
    expect(explicit.choice.baseURL).toBe(vllmPrimaryUrl);
    expect(typeof explicit.model === "object" && explicit.model.modelId).toBe("deepseek-v4");
  });

  test("rejects NEXT_PUBLIC_OPENAI_API_KEY, raw apiKey in AUTHORING_MODELS_JSON, and browser window execution", () => {
    expect(() =>
      parseAuthoringModelChoices({
        NEXT_PUBLIC_OPENAI_API_KEY: "forbidden-public-exposure",
      })
    ).toThrow(/NEXT_PUBLIC_OPENAI_API_KEY must NEVER be set/);

    expect(() =>
      parseAuthoringModelChoices({
        AUTHORING_MODELS_JSON: JSON.stringify([
          {
            id: "bad",
            label: "Bad",
            provider: "openai",
            modelId: "gpt-4.1",
            apiKey: "inline-secret-not-allowed",
          },
        ]),
      })
    ).toThrow(/apiKey is forbidden in JSON config/);

    const g = globalThis as unknown as { window?: unknown };
    g.window = {};
    try {
      expect(() => new AuthoringModelRegistry({})).toThrow(/strictly server-only/);
    } finally {
      delete g.window;
    }
  });
});
