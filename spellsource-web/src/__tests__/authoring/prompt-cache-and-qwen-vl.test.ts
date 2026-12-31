/**
 * @jest-environment node
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { generateText, stepCountIs, type ModelMessage } from "ai";
import type { GenerationContextJson } from "../../lib/authoring-types";
import { SpellsourceToolCore } from "../../server/authoring/core/tool-core";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../server/authoring/k8s-sandbox-client";
import {
  AuthoringModelRegistry,
  buildPromptCacheProviderOptions,
  extractCacheReadTokens,
} from "../../server/authoring/model-registry";
import { AuthoringQuotaManager } from "../../server/authoring/quotas";
import { allocateArtVariationBadges } from "../../server/authoring/stream-buffer";
import {
  AUTHORING_SYSTEM_PROMPT,
  buildDeterministicProjectSummary,
  computePromptPrefixSha256,
  createAuthoringAgentTools,
  serializeCanonicalPromptPrefix,
} from "../../server/authoring/tools";

jest.mock("../../server/native-hand-worker", () =>
  process.env.HAND_CARD_RENDERER_URL
    ? jest.requireActual("../../server/native-hand-worker")
    : {
        requestHandPng: async (payload: string) => {
          const sharpMod = require("sharp") as {
            default?: typeof import("sharp");
          } & ((input: Buffer) => import("sharp").Sharp);
          const sharpFn =
            (sharpMod.default as unknown as (input: Buffer) => import("sharp").Sharp) ??
            sharpMod;
          const parsed = JSON.parse(payload) as {
            entity?: { name?: string; description?: string; baseManaCost?: number };
          };
          const title = (parsed.entity?.name ?? "Card").replace(/[<>&"']/g, "");
          const desc = (parsed.entity?.description ?? "").replace(/[<>&"']/g, "");
          const svg = Buffer.from(
            `<svg width="408" height="632" xmlns="http://www.w3.org/2000/svg">
              <rect width="408" height="632" rx="20" fill="#181c30" stroke="#fab982" stroke-width="6"/>
              <rect x="28" y="310" width="352" height="58" rx="8" fill="#2a2442" stroke="#fab982" stroke-width="2"/>
              <text x="204" y="348" font-family="DejaVu Sans, sans-serif" font-size="28" font-weight="bold" fill="#ffffff" text-anchor="middle">${title}</text>
              <text x="204" y="430" font-family="DejaVu Sans, sans-serif" font-size="20" fill="#e9ecf8" text-anchor="middle">${desc}</text>
            </svg>`
          );
          return sharpFn(svg).png().toBuffer();
        },
      }
);

jest.setTimeout(240_000);

const offlineFetch = (async () => {
  throw new Error("ECONNREFUSED offline local tenant test");
}) as unknown as typeof fetch;

function estimateStaticTokenCount(text: string): number {
  // Standard conservative BPE token lower-bound (~3.8-4.2 chars/token or word+punctuation splits)
  const wordAndPunctTokens = text.match(/[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g) ?? [];
  return Math.min(Math.floor(text.length / 4), wordAndPunctTokens.length);
}

describe("Prompt-Cache Determinism & Live Local GPU-1 Qwen/Qwen3-VL-2B-Instruct Multimodal Tool Harness", () => {
  let spawnedVllm: ChildProcess | null = null;
  const vllmPort = 8091;
  const vllmBaseUrl = `http://127.0.0.1:${vllmPort}/v1`;
  const vllmHealthUrl = `http://127.0.0.1:${vllmPort}/health`;

  afterAll(async () => {
    if (spawnedVllm && spawnedVllm.pid) {
      const pid = spawnedVllm.pid;
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        spawnedVllm.kill("SIGTERM");
      }
      await new Promise((resolve) => setTimeout(resolve, 2500));
      try {
        process.kill(-pid, 0);
        process.kill(-pid, "SIGKILL");
      } catch {
        // already exited cleanly
      }
      spawnedVllm = null;
    }
  });

  test("Prompt-Cache Prefix Byte-Identity: AUTHORING_SYSTEM_PROMPT >= 1,200 tokens and system+tools SHA-256 stays 100% identical across cardsMap, revision, badge, and project mutations", async () => {
    const tokenEstimate = estimateStaticTokenCount(AUTHORING_SYSTEM_PROMPT);
    expect(tokenEstimate).toBeGreaterThanOrEqual(1350);
    expect(AUTHORING_SYSTEM_PROMPT).not.toContain("ACTIVE PROJECT CONTEXT");

    const gqlA = new AuthoringGraphQLDataClient(
      { userSub: "cache-designer-a", accessToken: "" },
      { fetchImpl: offlineFetch }
    );
    const projA = await gqlA.createProject({
      title: "Cache Stability Alpha",
      scope: "SINGLE_CARD",
    });
    const threadA = await gqlA.ensureChatThread(projA.id);
    let genCtxA: GenerationContextJson = threadA.generationContextJson;

    const coreA = new SpellsourceToolCore({
      userSub: "cache-designer-a",
      projectId: projA.id,
      threadId: threadA.id,
      gqlClient: gqlA,
      sandboxClient: new KubernetesAuthoringSandboxClient({
        userSub: "cache-designer-a",
        projectId: projA.id,
      }),
      quotaManager: new AuthoringQuotaManager({}, { forceInMemory: true }),
      getHeadState: async () => {
        const latest = (await gqlA.getProject(projA.id))!;
        return {
          headRevisionId: latest.headRevisionId,
          cardsMap: latest.headRevision?.cardsMap ?? {},
          encounterSpec: latest.headRevision?.encounterSpec ?? null,
          testsMap: latest.headRevision?.testsMap ?? {},
          generationContext: genCtxA,
        };
      },
      onGenerationContextUpdated: async (next) => {
        genCtxA = next;
      },
    });

    const prefixBefore = serializeCanonicalPromptPrefix(coreA);
    const shaBefore = computePromptPrefixSha256(coreA);

    // Mutate cardsMap, headRevisionId, and art badges (A1..A4)
    await coreA.upsertCards({
      summary: "Mutate project cardsMap and headRevisionId",
      cards: [
        {
          cardKey: "minion_ember_drake",
          cardDesc: {
            name: "Ember Drake",
            type: "MINION",
            heroClass: "RED",
            rarity: "EPIC",
            baseManaCost: 5,
            baseAttack: 5,
            baseHp: 5,
            race: "DRAGON",
            description: "Opener: Deal 3 damage.",
            battlecry: {
              targetSelection: "ANY",
              spell: { class: "DamageSpell", value: 3 },
            },
            collectible: true,
          },
        },
      ],
    });
    const alloc = allocateArtVariationBadges(genCtxA, [
      {
        sha256: "f".repeat(64),
        artUrl: `/art/${"f".repeat(64)}.png`,
        prompt: "ember drake pixel art",
        seed: 99,
        modelUri: "models:/flux3-pixel/56",
        createdAt: "2026-12-08T00:00:00Z",
      },
    ]);
    genCtxA = alloc.nextContext;

    const prefixAfter = serializeCanonicalPromptPrefix(coreA);
    const shaAfter = computePromptPrefixSha256(coreA);
    expect(shaAfter).toBe(shaBefore);
    expect(prefixAfter).toBe(prefixBefore);

    // Verify a completely different project produces the EXACT SAME static system+tools SHA-256!
    const projB = await gqlA.createProject({
      title: "Rogue Boss Beta",
      scope: "ROGUE_ENCOUNTER",
    });
    const coreB = new SpellsourceToolCore({
      ...coreA.ctx,
      projectId: projB.id,
    });
    expect(computePromptPrefixSha256(coreB)).toBe(shaBefore);

    // Verify canonical tool key ordering on createAuthoringAgentTools
    const agentTools = createAuthoringAgentTools(coreA.ctx);
    const toolKeys = Object.keys(agentTools);
    expect(toolKeys).toEqual([...toolKeys].sort());

    // Verify promptCacheKey provider options on both chat and bulk-recode namespaces
    expect(buildPromptCacheProviderOptions("spellsource-authoring", projA.id)).toEqual({
      openai: { promptCacheKey: `spellsource-authoring:${projA.id}` },
    });
    expect(buildPromptCacheProviderOptions("spellsource-bulk-recode", projA.id)).toEqual({
      openai: { promptCacheKey: `spellsource-bulk-recode:${projA.id}` },
    });

    // Verify buildDeterministicProjectSummary is deterministic regardless of key insertion order
    const hydratedA = (await gqlA.getProject(projA.id))!;
    const summary1 = buildDeterministicProjectSummary(hydratedA, genCtxA);
    const reversedCardsMap = Object.fromEntries(
      Object.entries(hydratedA.headRevision!.cardsMap).reverse()
    );
    const summary2 = buildDeterministicProjectSummary(
      {
        ...hydratedA,
        headRevision: { ...hydratedA.headRevision!, cardsMap: reversedCardsMap },
      },
      genCtxA
    );
    expect(summary1).toBe(summary2);
  });

  test("Live Local GPU-1 Qwen/Qwen3-VL-2B-Instruct VLM Harness: executes 2-turn tool call + rendered card PNG & QR code PNG vision inspection with verified prefix-cache hit (cacheReadTokens > 0)", async () => {
    const vllmBin = "/home/administrator/.local/bin/vllm";
    expect(fs.existsSync(vllmBin)).toBe(true);

    // Connect to :8091 if already serving, otherwise spawn Qwen3-VL-2B-Instruct on GPU-1
    let healthy = false;
    try {
      const probe = await fetch(vllmHealthUrl, { signal: AbortSignal.timeout(1500) });
      healthy = probe.ok;
    } catch {
      healthy = false;
    }

    if (!healthy) {
      let bestGpu = "1";
      try {
        const csv = execFileSync(
          "nvidia-smi",
          ["--query-gpu=index,memory.free", "--format=csv,noheader,nounits"],
          { encoding: "utf8" }
        );
        const parsed = csv
          .trim()
          .split("\n")
          .map((line) => {
            const [idx, free] = line.split(",").map((s) => s.trim());
            return { idx, free: Number(free) || 0 };
          })
          .sort((a, b) => b.free - a.free);
        if (parsed[0]?.idx) bestGpu = parsed[0].idx;
      } catch {
        // default to GPU 1
      }
      const logChunks: string[] = [];
      spawnedVllm = spawn(
        vllmBin,
        [
          "serve",
          "Qwen/Qwen3-VL-2B-Instruct",
          "--served-model-name",
          "qwen3-vl-2b",
          "--host",
          "127.0.0.1",
          "--port",
          String(vllmPort),
          "--dtype",
          "bfloat16",
          "--max-model-len",
          "28672",
          "--gpu-memory-utilization",
          "0.45",
          "--enforce-eager",
          "--enable-prefix-caching",
          "--enable-prompt-tokens-details",
          "--enable-auto-tool-choice",
          "--tool-call-parser",
          "hermes",
          "--limit-mm-per-prompt",
          '{"image":4}',
        ],
        {
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            CUDA_VISIBLE_DEVICES: bestGpu,
            HF_HUB_OFFLINE: "1",
          },
        }
      );

      const appendLog = (d: Buffer) => {
        logChunks.push(d.toString("utf8"));
        if (logChunks.length > 80) logChunks.shift();
      };
      spawnedVllm.stdout?.on("data", appendLog);
      spawnedVllm.stderr?.on("data", appendLog);

      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        if (spawnedVllm.exitCode !== null) {
          throw new Error(
            `vLLM exited prematurely with code ${spawnedVllm.exitCode}:\n${logChunks.join("")}`
          );
        }
        try {
          const res = await fetch(vllmHealthUrl, { signal: AbortSignal.timeout(2000) });
          if (res.ok) {
            healthy = true;
            break;
          }
        } catch {
          // still booting
        }
        await new Promise((r) => setTimeout(r, 1500));
      }

      if (!healthy) {
        throw new Error(`Timed out waiting for vLLM on :${vllmPort}:\n${logChunks.join("")}`);
      }
    }

    // Resolve Qwen3-VL-2B-Instruct through AuthoringModelRegistry (openai-compatible -> 127.0.0.1:8091/v1)
    const registry = new AuthoringModelRegistry({
      AUTHORING_MODELS_JSON: JSON.stringify([
        {
          id: "qwen3-vl-2b-local",
          label: "Qwen3-VL 2B Instruct (Local GPU-1 vLLM)",
          provider: "openai-compatible",
          providerId: "vllm",
          modelId: "qwen3-vl-2b",
          baseURL: vllmBaseUrl,
          contextTokens: 28672,
        },
      ]),
    });
    await registry.healthTracker.checkAll();
    const { model, publicDescriptor } = registry.resolveModel("qwen3-vl-2b-local");
    registry.healthTracker.stopPolling();
    expect(publicDescriptor.selfHosted).toBe(true);

    // Setup real stateful Spellsource project + tools
    const gqlClient = new AuthoringGraphQLDataClient(
      { userSub: "qwen-vl-designer", accessToken: "", email: "qwen@spellsource.com" },
      { fetchImpl: offlineFetch }
    );
    const project = await gqlClient.createProject({
      title: "Solaris VLM Project",
      scope: "SINGLE_CARD",
    });
    const thread = await gqlClient.ensureChatThread(project.id);
    let generationContext: GenerationContextJson = thread.generationContextJson;

    const toolCtx = {
      userSub: "qwen-vl-designer",
      projectId: project.id,
      threadId: thread.id,
      gqlClient,
      sandboxClient: new KubernetesAuthoringSandboxClient({
        userSub: "qwen-vl-designer",
        projectId: project.id,
      }),
      quotaManager: new AuthoringQuotaManager({}, { forceInMemory: true }),
      getHeadState: async () => {
        const latest = (await gqlClient.getProject(project.id))!;
        return {
          headRevisionId: latest.headRevisionId,
          cardsMap: latest.headRevision?.cardsMap ?? {},
          encounterSpec: latest.headRevision?.encounterSpec ?? null,
          testsMap: latest.headRevision?.testsMap ?? {},
          generationContext,
        };
      },
      onGenerationContextUpdated: async (next: GenerationContextJson) => {
        generationContext = next;
      },
    };
    const tools = createAuthoringAgentTools(toolCtx);
    const core = new SpellsourceToolCore(toolCtx);
    const providerOptions = buildPromptCacheProviderOptions("spellsource-authoring", project.id);

    // TURN 1: Qwen3-VL-2B-Instruct parses & executes `upsert_cards` to create "Solaris Sunweaver"
    const turn1ArgsJson = JSON.stringify(
      {
        summary: "Create Solaris Sunweaver",
        cards: [
          {
            cardKey: "minion_solaris_sunweaver",
            cardDesc: {
              name: "Solaris Sunweaver",
              type: "MINION",
              heroClass: "GOLD",
              rarity: "RARE",
              baseManaCost: 4,
              baseAttack: 4,
              baseHp: 5,
              description: "Guard.",
            },
          },
        ],
      },
      null,
      2
    );
    const turn1UserMsg: ModelMessage = {
      role: "user",
      content: `Call the \`upsert_cards\` tool right now with these exact JSON arguments:\n${turn1ArgsJson}\nDo not reply with plain text first; invoke \`upsert_cards\` directly.`,
    };

    const turn1 = await generateText({
      model,
      system: AUTHORING_SYSTEM_PROMPT,
      tools,
      providerOptions,
      temperature: 0,
      stopWhen: stepCountIs(1),
      messages: [turn1UserMsg],
    });

    expect(turn1.toolCalls.length).toBeGreaterThanOrEqual(1);
    expect(turn1.toolCalls[0].toolName).toBe("upsert_cards");
    expect(turn1.toolResults.length).toBeGreaterThanOrEqual(1);

    const turn1ToolOut = turn1.toolResults[0].output as Record<string, any>;
    expect(turn1ToolOut.status).toBe("COMMITTED");
    expect(turn1ToolOut.media).toBeDefined();
    expect(turn1ToolOut.media.length).toBeGreaterThanOrEqual(1);
    // The chat receives a preview URL. The model needs a separate inspection to see the pixels.
    expect(turn1ToolOut.media[0].metadata.uiOnly).toBe(true);
    const preview = await core.inspectProjectAndCatalogue({
      renderCardKeys: ["minion_solaris_sunweaver"],
      includeAnalytics: false,
    });
    const cardPngBase64 = preview.media![0].base64Data;
    expect(cardPngBase64).toMatch(/^iVBOR/);

    // Also generate a real PvP Match Invite / Shared Card QR code PNG via SpellsourceToolCore
    const qrOut = await core.manageCollectionDecksAndInvites({
      operation: "create_match_invite_qr",
      inviteTarget: "shared_card",
      sharedCardKey: "minion_solaris_sunweaver",
    });
    const qrPngBase64: string = qrOut.media![0].base64Data;

    // TURN 2: Feed Turn 1 history, the inspected card and the QR code PNG
    // with the EXACT SAME `system: AUTHORING_SYSTEM_PROMPT` + `tools` prefix to verify:
    // 1. Prefix cache hit (`cacheReadTokens > 0` / `cached_tokens > 0`), AND
    // 2. Qwen3-VL-2B-Instruct visually reads the rendered card title ("Solaris Sunweaver") and QR code!
    const turn2 = await generateText({
      model,
      system: AUTHORING_SYSTEM_PROMPT,
      tools,
      providerOptions,
      temperature: 0,
      stopWhen: stepCountIs(2),
      messages: [
        turn1UserMsg,
        ...turn1.response.messages,
        {
          role: "user",
          content: [
            {
              type: "file",
              data: Buffer.from(cardPngBase64, "base64"),
              mediaType: "image/png",
            },
            {
              type: "file",
              data: Buffer.from(qrPngBase64, "base64"),
              mediaType: "image/png",
            },
            {
              type: "text",
              text: "Answer directly without tools. Read the printed card name and identify the type of square barcode in the second image. What are they?",
            },
          ],
        },
      ],
    });

    const cachedPromptTokens = extractCacheReadTokens(turn2.usage);
    const totalInputTokens = turn2.usage.inputTokens ?? 0;

    // eslint-disable-next-line no-console
    console.info(
      `[Qwen3-VL-2B Live Harness] Turn 2 inputTokens=${totalInputTokens}, cacheReadTokens=${cachedPromptTokens}, reply=${JSON.stringify(
        turn2.text
      )}`
    );

    expect(cachedPromptTokens).toBeGreaterThan(1000);
    expect(turn2.usage.inputTokenDetails?.cacheReadTokens).toBe(cachedPromptTokens);
    expect(turn2.text).toMatch(/Solaris\s+Sunweaver/i);
    expect(turn2.text).toMatch(/QR/i);
  });
});
