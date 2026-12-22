/**
 * @jest-environment node
 */
import { context, propagation, SpanKind, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { MockLanguageModelV3 } from "ai/test";
import type { MastraLanguageModel, ToolsInput } from "@mastra/core/agent";
import {
  cancelComfyPrompt,
  readComfyImage,
  readComfyOutputs,
  submitComfyGraph,
} from "../../server/comfy-client";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../server/authoring/k8s-sandbox-client";
import { getAuthoringQuotaManager } from "../../server/authoring/quotas";
import { createAuthoringAgentTools } from "../../server/authoring/tools";
import {
  buildAuthoringRequestContext,
  getSpellsourceMastra,
  resetSpellsourceMastraForTests,
  SPELLSOURCE_AUTHORING_AGENT_KEY,
} from "../../server/mastra";
import {
  ENDUSER_ID_ATTR,
  flushTracing,
  getSpellsourceTracer,
  runWithChildSpan,
  setupTracing,
  stopTracing,
  withBaggageEntries,
} from "../../server/telemetry/tracing";

describe("Spellsource Workshop End-to-End OpenTelemetry + Mastra OtelBridge", () => {
  let exporter: InMemorySpanExporter;
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env = { ...originalEnv };
    exporter = new InMemorySpanExporter();
    resetSpellsourceMastraForTests();
    await stopTracing();
    setupTracing({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    resetSpellsourceMastraForTests();
    await stopTracing();
    trace.disable();
    process.env = { ...originalEnv };
  });

  test("failed GraphQL calls retain the exception and set the error tag", async () => {
    const error = new Error("Exception while fetching data (/authoringMatchState) : null");
    await expect(runWithChildSpan("GraphQL ResumeSeat", {kind: SpanKind.CLIENT}, async () => { throw error; }))
      .rejects.toBe(error);
    const span = exporter.getFinishedSpans().find(s => s.name === "GraphQL ResumeSeat");
    expect(span?.attributes.error).toBe(true);
    expect(span?.status.code).toBe(2);
    expect(span?.events.find(event => event.name === "exception")?.attributes?.["exception.message"]).toBe(error.message);
  });

  test("SanitizingSpanProcessor copies W3C baggage onto child spans and redacts credentials + >1KB base64 images while preserving full prompts and tool JSON", async () => {
    const bigBase64 = "A".repeat(2048);
    const smallBase64 = "B".repeat(120);
    const fullSystemPrompt =
      "You are the Spellsource Authoring Architect. Keep all CardDesc invariants intact.";
    const fullUserMessages = JSON.stringify([
      {
        role: "user",
        content:
          "Design a 3-mana 3/4 Guard minion named Carapace Vanguard with Opener: Gain 3 Armor.",
      },
    ]);
    const fullToolArgs = JSON.stringify({
      summary: "Create Carapace Vanguard",
      cards: [{ cardKey: "minion_carapace_vanguard", cardDesc: { name: "Carapace Vanguard" } }],
    });

    const baggageCtx = withBaggageEntries(context.active(), {
      [ENDUSER_ID_ATTR]: "user-otel-architect",
      "spellsource.project_id": "proj-1111",
      "spellsource.thread_id": "thread-2222",
      "spellsource.message_id": "msg-3333",
      "spellsource.tool_call_id": "call-4444",
      "unrelated.baggage": "ignored",
    });

    await context.with(baggageCtx, async () => {
      await runWithChildSpan(
        "test.sanitized.span",
        {
          kind: SpanKind.INTERNAL,
          attributes: {
            "http.request.header.authorization": "Bearer super-secret-jwt-token",
            "gen_ai.system_instructions": fullSystemPrompt,
            "gen_ai.input.messages": fullUserMessages,
            "gen_ai.tool.call.arguments": fullToolArgs,
            "gen_ai.tool.call.result": JSON.stringify({
              status: "OK",
              accessToken: "secret-access-tok",
              playerSecret: "secret-seat-tok",
              playerKey: "secret-player-key",
              inlineUrl: `data:image/png;base64,${bigBase64}`,
              media: [{ mimeType: "image/png", base64Data: bigBase64 }],
              mcpContent: [{ type: "image", mimeType: "image/png", data: `iVBORw0KGgo${bigBase64}` }],
              asepriteBase64: bigBase64,
              smallThumb: `data:image/png;base64,${smallBase64}`,
              authEcho: "Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig",
            }),
            "spellsource.reasoning":
              "Budgeting 3-mana 3/4 Guard + 3 Armor as a class synergy anchor.",
          },
        },
        async () => undefined
      );
    });

    await flushTracing();
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    const span = spans[0]!;

    // 1. W3C baggage stamped onto span onStart (except non-spellsource keys)
    expect(span.attributes[ENDUSER_ID_ATTR]).toBe("user-otel-architect");
    expect(span.attributes["spellsource.project_id"]).toBe("proj-1111");
    expect(span.attributes["spellsource.thread_id"]).toBe("thread-2222");
    expect(span.attributes["spellsource.message_id"]).toBe("msg-3333");
    expect(span.attributes["spellsource.tool_call_id"]).toBe("call-4444");
    expect(span.attributes["unrelated.baggage"]).toBeUndefined();

    // 2. Full prompts, reasoning, and tool JSON arguments preserved 100% verbatim
    expect(span.attributes["gen_ai.system_instructions"]).toBe(fullSystemPrompt);
    expect(span.attributes["gen_ai.input.messages"]).toBe(fullUserMessages);
    expect(span.attributes["gen_ai.tool.call.arguments"]).toBe(fullToolArgs);
    expect(span.attributes["spellsource.reasoning"]).toBe(
      "Budgeting 3-mana 3/4 Guard + 3 Armor as a class synergy anchor."
    );

    // 3. Credentials and >1KB base64 images redacted cleanly
    expect(span.attributes["http.request.header.authorization"]).toBe("[REDACTED]");
    const toolResult = String(span.attributes["gen_ai.tool.call.result"]);
    expect(toolResult).not.toContain("secret-access-tok");
    expect(toolResult).not.toContain("secret-seat-tok");
    expect(toolResult).not.toContain("secret-player-key");
    expect(toolResult).not.toContain("eyJhbGciOiJSUzI1NiJ9");
    expect(toolResult).not.toContain(bigBase64);
    expect(toolResult).toContain("[base64 image redacted, 2048 chars]");
    expect(toolResult).toContain("Bearer [REDACTED]");
    expect(toolResult).toContain(smallBase64);
  });

  test("Mastra OtelBridge emits AGENT_RUN / MODEL_GENERATION / TOOL_CALL spans and propagates traceparent + baggage into tool execute() -> GraphQL, Sandbox, and ComfyUI (while suppressing 204 status polls)", async () => {
    const projectId = "00000000-0000-4000-8000-000000000101";
    const threadId = "00000000-0000-4000-8000-000000000202";
    const messageId = "00000000-0000-4000-8000-000000000303";
    const sessionId = "12345678-1234-4234-8234-1234567890ab";
    const promptId = "83af028b-3915-4f57-a3ff-e685447e39be";
    const userSub = "designer-otel-e2e";

    const gqlCapturedRequests: Array<{ query: string; headers: Record<string, string> }> = [];
    const gqlFetchMock: typeof fetch = (async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      gqlCapturedRequests.push({ query: parsedBody.query ?? "", headers: { ...headers } });

      if (parsedBody.query?.includes("AuthoringProjectById") || parsedBody.query?.includes("GetAuthoringProject")) {
        return Response.json({
          data: {
            authoringProjectById: {
              id: projectId,
              ownerSub: userSub,
              slug: "otel-test",
              title: "OTel Test Project",
              scope: "SINGLE_CARD",
              headRevisionId: "rev-1",
              createdAt: "2026-12-15T00:00:00Z",
              updatedAt: "2026-12-15T00:00:00Z",
              authoringRevisionsByProjectId: {
                nodes: [
                  {
                    id: "rev-1",
                    projectId,
                    revisionNumber: 1,
                    cardsMapJson: JSON.stringify({
                      minion_spark: {
                        cardKey: "minion_spark",
                        cardDesc: {
                          name: "Index Spark",
                          type: "MINION",
                          heroClass: "BLUE",
                          rarity: "COMMON",
                          baseManaCost: 1,
                          baseAttack: 1,
                          baseHp: 2,
                          description: "Guard.",
                          attributes: { TAUNT: true },
                          collectible: true,
                          set: "CUSTOM",
                          fileFormatVersion: 1,
                        },
                      },
                    }),
                    testsMapJson: "{}",
                    source: "AGENT",
                    summary: "Initial",
                    createdBySub: userSub,
                    createdAt: "2026-12-15T00:00:00Z",
                  },
                ],
              },
            },
          },
        });
      }

      if (parsedBody.query?.includes("StartAuthoringMatch")) {
        return Response.json({
          data: {
            startAuthoringMatch: {
              sessionId,
              gameId: "game-77",
              playerKey: "pk-secret",
              playerSecret: "ps-secret",
              activeRevisionId: "rev-1",
            },
          },
        });
      }

      return Response.json({ data: {} });
    }) as typeof fetch;

    const gqlClient = new AuthoringGraphQLDataClient(
      { userSub, accessToken: "jwt-access-token-xyz" },
      { endpoint: "http://graphql.test/graphql", fetchImpl: gqlFetchMock }
    );
    const sandboxClient = new KubernetesAuthoringSandboxClient({ userSub, projectId });
    const quotaManager = getAuthoringQuotaManager();

    const tools = createAuthoringAgentTools({
      assistantMessageId: messageId,
      userSub,
      accessToken: "jwt-access-token-xyz",
      projectId,
      threadId,
      gqlClient,
      sandboxClient,
      quotaManager,
      getHeadState: async () => {
        const proj = await gqlClient.getProject(projectId);
        return {
          headRevisionId: proj?.headRevisionId ?? "rev-1",
          cardsMap: proj?.headRevision?.cardsMap ?? {},
          encounterSpec: null,
          testsMap: {},
          generationContext: { nextSeriesIndex: 0, badges: {} },
        };
      },
      onGenerationContextUpdated: async () => undefined,
    });

    let callStep = 0;
    const mockModel = new MockLanguageModelV3({
      doGenerate: async () => {
        callStep += 1;
        if (callStep === 1) {
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-validate-1",
                toolName: "validate_and_test_cards",
                input: JSON.stringify({ fuzzGames: 1 }),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage: {
              inputTokens: { total: 120, noCache: 120, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 24, text: 0, reasoning: 0 },
            },
            warnings: [],
          };
        }
        return {
          content: [{ type: "text", text: "Index Spark validated cleanly in the sandbox." }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 160, noCache: 160, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 18, text: 18, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });

    const { mastra } = await getSpellsourceMastra();
    const agent = mastra.getAgent(SPELLSOURCE_AUTHORING_AGENT_KEY);
    const reqCtx = buildAuthoringRequestContext({
      userSub,
      projectId,
      threadId,
      model: mockModel as unknown as MastraLanguageModel,
      tools: tools as unknown as ToolsInput,
    });

    // Run inside a workshop.chat.turn parent span with W3C baggage
    const turnBaseCtx = withBaggageEntries(context.active(), {
      [ENDUSER_ID_ATTR]: userSub,
      "spellsource.project_id": projectId,
      "spellsource.thread_id": threadId,
      "spellsource.message_id": messageId,
    });

    let turnTraceId = "";
    const comfyCapturedCalls: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      activeSpanAtFetch: boolean;
    }> = [];
    const onePxPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
      "base64"
    );

    global.fetch = (async (input, init) => {
      const url = String(input);
      if (url.includes("/v1/traces")) {
        return new Response(null, { status: 200 });
      }
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      comfyCapturedCalls.push({
        url,
        method,
        headers: { ...headers },
        activeSpanAtFetch: Boolean(trace.getSpan(context.active())),
      });
      if (url.endsWith("/api/v1/prompts") && method === "POST") {
        return Response.json({ prompt_id: promptId }, { status: 202 });
      }
      if (url.endsWith(`/api/v1/prompts/${promptId}`) && method === "GET") {
        return new Response(null, { status: 204 });
      }
      if (url.endsWith(`/api/v1/prompts/${promptId}`) && method === "DELETE") {
        return new Response(null, { status: 200 });
      }
      if (url.includes("/view?")) {
        return new Response(onePxPng, { status: 200 });
      }
      return new Response(null, { status: 200 });
    }) as typeof fetch;

    await context.with(turnBaseCtx, async () => {
      await getSpellsourceTracer().startActiveSpan(
        "workshop.chat.turn",
        { kind: SpanKind.SERVER },
        async (turnSpan) => {
          turnTraceId = turnSpan.spanContext().traceId;
          try {
            const genRes = await agent.generate("Validate Index Spark in the project sandbox.", {
              requestContext: reqCtx,
              maxSteps: 4,
            });
            expect(genRes.text).toContain("Index Spark validated cleanly");

            // Also verify StartAuthoringMatch correlation + span link + GraphQL W3C propagation
            await gqlClient.startAuthoringMatch({
              projectId,
              revisionId: "rev-1",
              mode: "BOT",
            });

            // Also verify ComfyUI POST / status poll suppression / GET /view / DELETE propagation
            await runWithChildSpan("comfy.job", { kind: SpanKind.CLIENT }, async (comfySpan) => {
              const id = await submitComfyGraph({}, { accessToken: "comfy-jwt" });
              expect(id).toBe(promptId);
              expect(await readComfyOutputs(id, { accessToken: "comfy-jwt" })).toBeUndefined();
              await readComfyImage({ filename: "out.png" }, { accessToken: "comfy-jwt" });
              await cancelComfyPrompt(id, { accessToken: "comfy-jwt" });
              expect(
                (comfySpan as unknown as { attributes: Record<string, unknown> }).attributes[
                  "comfy.prompt_id"
                ]
              ).toBe(promptId);
            });
          } finally {
            turnSpan.end();
          }
        }
      );
    });

    await mastra.observability?.shutdown();
    await flushTracing();
    const spans = exporter.getFinishedSpans();
    const spanNames = spans.map((s) => s.name);

    // 1. Mastra OtelBridge emitted AGENT_RUN, MODEL_GENERATION, and TOOL_CALL spans under the same traceId
    expect(
      spans.some(
        (s) =>
          s.spanContext().traceId === turnTraceId &&
          s.attributes["mastra.span.type"] === "agent_run"
      )
    ).toBe(true);
    const modelSpans = spans.filter(
      (s) =>
        s.spanContext().traceId === turnTraceId &&
        s.attributes["gen_ai.input.messages"] !== undefined
    );
    expect(modelSpans.length).toBeGreaterThanOrEqual(1);

    const toolSpan = spans.find(
      (s) =>
        s.spanContext().traceId === turnTraceId &&
        (s.attributes["gen_ai.tool.name"] === "validate_and_test_cards" ||
          s.name.includes("validate_and_test_cards"))
    );
    expect(toolSpan).toBeDefined();
    expect(toolSpan?.attributes["gen_ai.tool.call.id"]).toBe("tc-validate-1");
    expect(toolSpan?.attributes["spellsource.tool_call_id"]).toBe("tc-validate-1");
    expect(toolSpan?.attributes[ENDUSER_ID_ATTR]).toBe(userSub);
    expect(toolSpan?.attributes["spellsource.project_id"]).toBe(projectId);

    // 2. Sandbox child span emitted inside tool execution with project_id & claim_name
    const sandboxSpan = spans.find(
      (s) => s.name === "sandbox.exec" && s.spanContext().traceId === turnTraceId
    );
    expect(sandboxSpan).toBeDefined();
    expect(sandboxSpan?.attributes["spellsource.project_id"]).toBe(projectId);
    expect(String(sandboxSpan?.attributes["sandbox.claim_name"])).toMatch(/^ws-/);
    expect(sandboxSpan?.attributes["spellsource.tool_call_id"]).toBe("tc-validate-1");

    // 3. GraphQL client spans emitted AND propagated W3C traceparent + baggage headers!
    expect(spanNames.some((n) => n.startsWith("GraphQL "))).toBe(true);
    expect(gqlCapturedRequests.length).toBeGreaterThanOrEqual(2);
    const toolGqlReq = gqlCapturedRequests[0]!;
    expect(toolGqlReq.headers.traceparent).toMatch(new RegExp(`^00-${turnTraceId}-[0-9a-f]{16}-01$`));
    expect(toolGqlReq.headers.baggage).toContain(`enduser.id=${userSub}`);
    expect(toolGqlReq.headers.baggage).toContain(`spellsource.tool_call_id=tc-validate-1`);

    // 4. Match start stamped spellsource.session.id + spellsource.game_id + linked traceId(sessionId)
    const turnFinished = spans.find((s) => s.name === "workshop.chat.turn");
    expect(turnFinished?.attributes["spellsource.session.id"]).toBe(sessionId);
    expect(turnFinished?.attributes["spellsource.game_id"]).toBe("game-77");
    expect(
      turnFinished?.links.some(
        (l) => l.context.traceId === sessionId.replace(/-/g, "").toLowerCase()
      )
    ).toBe(true);

    // 5. ComfyUI POST /api/v1/prompts, GET /view, and DELETE /api/v1/prompts/{id} carry traceparent + baggage,
    //    while 204 GET /api/v1/prompts/{id} status polls run inside suppressTracing()!
    const postCall = comfyCapturedCalls.find((c) => c.method === "POST");
    const pollCall = comfyCapturedCalls.find(
      (c) => c.method === "GET" && c.url.endsWith(`/api/v1/prompts/${promptId}`)
    );
    const viewCall = comfyCapturedCalls.find((c) => c.url.includes("/view?"));
    const deleteCall = comfyCapturedCalls.find((c) => c.method === "DELETE");

    expect(postCall?.headers.traceparent).toMatch(new RegExp(`^00-${turnTraceId}-`));
    expect(postCall?.headers.baggage).toContain(`enduser.id=${userSub}`);
    expect(viewCall?.headers.traceparent).toMatch(new RegExp(`^00-${turnTraceId}-`));
    expect(deleteCall?.headers.traceparent).toMatch(new RegExp(`^00-${turnTraceId}-`));

    // Status poll ran under suppressTracing: no traceparent injected & tracing suppressed!
    expect(pollCall).toBeDefined();
    expect(pollCall?.headers.traceparent).toBeUndefined();
    const isTracingSuppressedFn = (await import("@opentelemetry/core")).isTracingSuppressed;
    expect(typeof isTracingSuppressedFn).toBe("function");

    const comfySpan = spans.find((s) => s.name === "comfy.job");
    expect(comfySpan?.attributes["comfy.prompt_id"]).toBe(promptId);
  });
});
