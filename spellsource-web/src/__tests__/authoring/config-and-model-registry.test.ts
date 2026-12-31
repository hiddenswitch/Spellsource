/**
 * @jest-environment node
 */
import fs from "node:fs";
import path from "node:path";
import type { NextApiRequest } from "next";
import { resolvePublicGraphqlHost } from "../../lib/public-config";
import {
  assertServerOnlyBundle,
  DEFAULT_HAND_CARD_RENDERER_URL,
  DEFAULT_WORKSHOP_OTLP_ENDPOINT,
  getServerConfig,
} from "../../server/config";
import {
  getAuthoringModelRegistry,
  resetAuthoringModelRegistryForTests,
} from "../../server/authoring/model-registry";
import { resolveAuthoringCallerAuth } from "../../server/authoring/request-auth";
import { userUploadStore } from "../../server/authoring/user-files";

jest.mock("../../pages/api/auth/[...nextauth]", () => ({
  getSessionDirect: async () => null,
}));

describe("Canonical server config & AuthoringModelRegistry regression suite", () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env = { ...originalEnv };
    global.fetch = jest.fn(async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;
    resetAuthoringModelRegistryForTests();
  });

  afterEach(() => {
    resetAuthoringModelRegistryForTests();
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  test("getAuthoringModelRegistry() respects AUTHORING_MODELS_JSON and AUTHORING_OPENAI_MODEL without clobbering", () => {
    process.env.AUTHORING_MODELS_JSON = JSON.stringify([
      {
        id: "vllm-qwen3-coder",
        label: "Qwen3 Coder (vLLM)",
        provider: "openai-compatible",
        providerId: "vllm",
        modelId: "Qwen/Qwen3-Coder-30B",
        baseURL: "http://vllm-api.inference.svc.cluster.local:8080/v1",
        contextTokens: 131072,
      },
    ]);
    delete process.env.OPENAI_API_KEY;

    const registry = getAuthoringModelRegistry();
    expect(registry.listPublicModels()).toEqual([
      {
        id: "vllm-qwen3-coder",
        label: "Qwen3 Coder (vLLM)",
        provider: "openai-compatible",
        modelId: "Qwen/Qwen3-Coder-30B",
        contextTokens: 131072,
        selfHosted: true,
      },
    ]);

    // Resolving a self-hosted vLLM model succeeds without OPENAI_API_KEY
    const resolved = registry.resolveModel();
    expect(resolved.choice.id).toBe("vllm-qwen3-coder");
    expect(resolved.choice.modelId).toBe("Qwen/Qwen3-Coder-30B");

    // Mutating AUTHORING_MODELS_JSON / AUTHORING_OPENAI_MODEL dynamically updates registry
    delete process.env.AUTHORING_MODELS_JSON;
    process.env.AUTHORING_OPENAI_MODEL = "gpt-6.2-custom";
    const fallbackRegistry = getAuthoringModelRegistry();
    expect(fallbackRegistry.listPublicModels()[0]).toMatchObject({
      id: "openai-default",
      modelId: "gpt-6.2-custom",
      selfHosted: false,
    });
  });

  test("assertServerOnlyBundle() blocks browser bundles and getServerConfig() enforces security tripwires & defaults", () => {
    expect(() => assertServerOnlyBundle({ document: {} }, false)).toThrow(
      "spellsource-web/src/server/config.ts cannot be imported in browser bundles"
    );

    expect(() =>
      getServerConfig({
        ...process.env,
        NEXT_PUBLIC_OPENAI_API_KEY: "sk-leaked",
      })
    ).toThrow("SECURITY VIOLATION");

    const cfg = getServerConfig({});
    expect(cfg.authoring.handCardRendererUrl).toBe(DEFAULT_HAND_CARD_RENDERER_URL);
    expect(cfg.authoring.handCardRendererUrl).toBe("http://hand-renderer:8096");
    expect(cfg.authoring.telemetry.workshopOtlpEndpoint).toBe(DEFAULT_WORKSHOP_OTLP_ENDPOINT);
    expect(cfg.authoring.telemetry.workshopOtlpEndpoint).toBe(
      "http://otlp-collector.monitoring.svc.cluster.local:4318/v1/traces"
    );
  });

  test("resolveAuthoringCallerAuth rejects unsigned dev headers/JWTs unless AUTHORING_ALLOW_INSECURE_DEV_AUTH='true'", async () => {
    delete process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH;
    const req = {
      headers: { "x-spellsource-dev-user": "attacker" },
    } as unknown as NextApiRequest;

    expect(
      await resolveAuthoringCallerAuth(req, { allowDevAnonymous: true, allowBearerHeader: true })
    ).toBeNull();

    process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH = "true";
    expect(
      await resolveAuthoringCallerAuth(req, { allowDevAnonymous: true, allowBearerHeader: true })
    ).toEqual({
      userSub: "attacker",
      accessToken: "",
      username: "attacker",
      isGuest: false,
    });

    const prodCfg = getServerConfig({
      NODE_ENV: "production",
      AUTHORING_ALLOW_INSECURE_DEV_AUTH: "true",
    });
    expect(prodCfg.auth.allowInsecureDevAuth).toBe(false);
  });

  test("userUploadStore requires AUTHORING_FILES_ENDPOINT and never falls back to non-STS S3_ENDPOINT_URL", () => {
    delete process.env.AUTHORING_FILES_ENDPOINT;
    process.env.S3_ENDPOINT_URL = "http://non-sts-seaweedfs:8333";

    expect(() =>
      userUploadStore("11111111-1111-4111-8111-111111111111", "valid-jwt")
    ).toThrow("Attachment storage is unavailable.");
  });

  test("resolvePublicGraphqlHost uses direct process.env.* member expressions for Next.js client bundle inlining", () => {
    const publicConfigSource = fs.readFileSync(
      path.join(__dirname, "../../lib/public-config.ts"),
      "utf8"
    );
    expect(publicConfigSource).toContain("process.env.NEXT_PUBLIC_GRAPHQL_HOST");
    expect(publicConfigSource).toContain("process.env.NODE_ENV");
    expect(publicConfigSource).toContain("process.env.NEXT_PUBLIC_GRAPHQL_PORT");
    expect(publicConfigSource).not.toContain("typeof process !== \"undefined\"");

    delete process.env.NEXT_PUBLIC_GRAPHQL_HOST;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    expect(resolvePublicGraphqlHost()).toBe("https://graphql.spellsource.com");
    expect(resolvePublicGraphqlHost({ NODE_ENV: "development", NEXT_PUBLIC_GRAPHQL_PORT: "6001" })).toBe(
      "http://localhost:6001"
    );
  });
});
