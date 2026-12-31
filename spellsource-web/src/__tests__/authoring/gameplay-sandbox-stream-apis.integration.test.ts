/** @jest-environment node */
import type { UIMessageChunk } from "ai";
import { graphql, parse, subscribe } from "graphql";
import type { SandboxValidationReport } from "../../lib/authoring-types";
import { followRun, stopActiveRun } from "../../server/authoring/chat-runs";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";
import { KubernetesAuthoringSandboxClient } from "../../server/authoring/k8s-sandbox-client";
import { AuthoringQuotaManager } from "../../server/authoring/quotas";
import * as serverConfig from "../../server/config";
import * as tracing from "../../server/telemetry/tracing";

jest.mock("../../server/authoring/chat-runs", () => {
  const actual = jest.requireActual("../../server/authoring/chat-runs");
  return {
    ...actual,
    followRun: jest.fn(),
    stopActiveRun: jest.fn(),
  };
});

const mockFollowRun = followRun as jest.Mock;
const mockStopActiveRun = stopActiveRun as jest.Mock;

const execGqlSpy = jest.spyOn(AuthoringGraphQLDataClient.prototype, "executeGraphQL");
const getProjectSpy = jest.spyOn(AuthoringGraphQLDataClient.prototype, "getProject");
const canReadThreadSpy = jest.spyOn(AuthoringGraphQLDataClient.prototype, "canReadThread");
const getThreadMessagesSpy = jest.spyOn(AuthoringGraphQLDataClient.prototype, "getThreadMessages");
const validateAndTestCardsSpy = jest.spyOn(
  KubernetesAuthoringSandboxClient.prototype,
  "validateAndTestCards"
);
const recordUsageSpy = jest.spyOn(AuthoringQuotaManager.prototype, "recordUsage");
const recordFailureSpy = jest.spyOn(tracing, "recordFailure").mockImplementation(() => {});

const AUTH_CTX = {
  auth: { userSub: "user-1", accessToken: "tok-1", isGuest: false },
};

function makeSandboxReport(
  overrides: Partial<SandboxValidationReport> = {}
): SandboxValidationReport {
  return {
    status: "PASSED",
    sandboxBackend: "kubernetes-agent-sandbox",
    durationMs: 420,
    cardResults: {},
    testAssertions: [],
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  recordUsageSpy.mockResolvedValue(undefined);
});

describe("authoringRogueRun & mutateAuthoringRogueRun GraphQL integration", () => {
  const sampleRun = {
    id: "run-101",
    state: "CHOOSE_REWARD",
    heroClass: "BLUE",
    deck: ["minion_test"],
    opponentDeck: [],
    opponentInfo: null,
    gold: 50,
    lives: 3,
    bossesDefeated: 1,
    currentChoice: {
      id: "choice-7",
      type: "EQUIPMENT",
      cards: [],
      packSize: 3,
      canPick: true,
      canReroll: true,
    },
  };

  const QUERY_ROGUE = "query { authoringRogueRun }";
  const MUTATE_ROGUE =
    "mutation MutateAuthoringRogueRun($action: String!, $payloadJson: String) { mutateAuthoringRogueRun(action: $action, payloadJson: $payloadJson) }";

  test("enforces authentication on authoringRogueRun and mutateAuthoringRogueRun", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    const rUnauth = await graphql({
      schema,
      source: QUERY_ROGUE,
      contextValue: { auth: null },
    });
    expect(rUnauth.errors?.[0]?.message).toMatch(/UNAUTHENTICATED/i);
    expect(execGqlSpy).not.toHaveBeenCalled();
  });

  test("authoringRogueRun returns active rogueRun or null when none exists", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    execGqlSpy.mockResolvedValueOnce({ currentRogueRun: sampleRun });
    const r1 = await graphql({ schema, source: QUERY_ROGUE, contextValue: AUTH_CTX });
    expect(r1.errors).toBeUndefined();
    expect(JSON.parse(String(r1.data?.authoringRogueRun))).toEqual({ rogueRun: sampleRun });

    execGqlSpy.mockResolvedValueOnce({ currentRogueRun: undefined });
    const r2 = await graphql({ schema, source: QUERY_ROGUE, contextValue: AUTH_CTX });
    expect(r2.errors).toBeUndefined();
    expect(JSON.parse(String(r2.data?.authoringRogueRun))).toEqual({ rogueRun: null });
  });

  test("mutateAuthoringRogueRun action=start normalizes heroClass and defaults to BLUE", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    execGqlSpy.mockResolvedValueOnce({ startRogueRun: { ...sampleRun, heroClass: "RED" } });
    const r1 = await graphql({
      schema,
      source: MUTATE_ROGUE,
      variableValues: {
        action: "start",
        payloadJson: JSON.stringify({ heroClass: "  red " }),
      },
      contextValue: AUTH_CTX,
    });
    expect(r1.errors).toBeUndefined();
    expect(JSON.parse(String(r1.data?.mutateAuthoringRogueRun))).toEqual({
      rogueRun: { ...sampleRun, heroClass: "RED" },
    });
    expect(execGqlSpy).toHaveBeenCalledWith(expect.stringContaining("StartAuthoringRogueRun"), {
      heroClass: "RED",
    });

    execGqlSpy.mockResolvedValueOnce({ startRogueRun: sampleRun });
    const r2 = await graphql({
      schema,
      source: MUTATE_ROGUE,
      variableValues: { action: "start" },
      contextValue: AUTH_CTX,
    });
    expect(r2.errors).toBeUndefined();
    expect(execGqlSpy).toHaveBeenLastCalledWith(expect.stringContaining("StartAuthoringRogueRun"), {
      heroClass: "BLUE",
    });
  });

  test("mutateAuthoringRogueRun author_card rejects when no active run, no open choice, or non-equipment choice", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    execGqlSpy.mockResolvedValueOnce({ currentRogueRun: null });
    const rNoRun = await graphql({
      schema,
      source: MUTATE_ROGUE,
      variableValues: {
        action: "author_card",
        payloadJson: JSON.stringify({ name: "Sunblade" }),
      },
      contextValue: AUTH_CTX,
    });
    expect(rNoRun.errors?.[0]?.message).toMatch(/No active Rogue Run found/i);

    execGqlSpy.mockResolvedValueOnce({
      currentRogueRun: { id: "run-5", state: "IN_MATCH", currentChoice: null },
    });
    const rNoChoice = await graphql({
      schema,
      source: MUTATE_ROGUE,
      variableValues: {
        action: "author_card",
        payloadJson: JSON.stringify({ name: "Sunblade" }),
      },
      contextValue: AUTH_CTX,
    });
    expect(rNoChoice.errors?.[0]?.message).toContain("Active Rogue Run #run-5");
    expect(rNoChoice.errors?.[0]?.message).toContain("IN_MATCH");

    execGqlSpy.mockResolvedValueOnce({
      currentRogueRun: {
        id: "run-5",
        state: "CHOOSE_REWARD",
        currentChoice: { id: "choice-2", type: "CARD_PACK" },
      },
    });
    const rWrongType = await graphql({
      schema,
      source: MUTATE_ROGUE,
      variableValues: {
        action: "author_card",
        payloadJson: JSON.stringify({ name: "Sunblade" }),
      },
      contextValue: AUTH_CTX,
    });
    expect(rWrongType.errors?.[0]?.message).toMatch(/equipment or treasure/i);
  });

  test("mutateAuthoringRogueRun author_card validates required card name", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    const rEmpty = await graphql({
      schema,
      source: MUTATE_ROGUE,
      variableValues: {
        action: "author_card",
        payloadJson: JSON.stringify({ choiceId: "choice-7", name: "   " }),
      },
      contextValue: AUTH_CTX,
    });
    expect(rEmpty.errors?.[0]?.message).toBe("Card name is required");
    expect(execGqlSpy).not.toHaveBeenCalled();
  });

  test("mutateAuthoringRogueRun author_card resolves choice from active run and applies defaults", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    execGqlSpy
      .mockResolvedValueOnce({
        currentRogueRun: {
          id: "run-101",
          state: "CHOOSE_REWARD",
          currentChoice: { id: "choice-7", type: "EQUIPMENT" },
        },
      })
      .mockResolvedValueOnce({
        authorRogueChoiceCard: {
          cardId: "minion_ember_fox",
          cardJson: JSON.stringify({ name: "Ember Fox" }),
          rogueRun: sampleRun,
        },
      });

    const r = await graphql({
      schema,
      source: MUTATE_ROGUE,
      variableValues: {
        action: "author_card",
        payloadJson: JSON.stringify({ name: "  Ember Fox  " }),
      },
      contextValue: AUTH_CTX,
    });
    expect(r.errors).toBeUndefined();
    expect(JSON.parse(String(r.data?.mutateAuthoringRogueRun))).toEqual({
      cardId: "minion_ember_fox",
      cardJson: JSON.stringify({ name: "Ember Fox" }),
      rogueRun: sampleRun,
    });
    expect(execGqlSpy).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("AuthorCardForRogueRun"),
      {
        input: {
          choiceId: "choice-7",
          name: "Ember Fox",
          cardType: "MINION",
          manaCost: 3,
          attack: 3,
          hp: 4,
          description: "",
          artSpriteNamed: null,
        },
      }
    );
  });

  test("mutateAuthoringRogueRun author_card uses explicit choiceId and preserves zero-valued numeric stats", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    execGqlSpy.mockResolvedValueOnce({
      authorRogueChoiceCard: {
        cardId: "spell_spark",
        cardJson: JSON.stringify({ name: "Index Spark" }),
        rogueRun: sampleRun,
      },
    });

    const r = await graphql({
      schema,
      source: MUTATE_ROGUE,
      variableValues: {
        action: "author_card",
        payloadJson: JSON.stringify({
          choiceId: 42,
          name: "Index Spark",
          cardType: "spell",
          manaCost: 0,
          attack: 0,
          hp: 0,
          description: "Deal 1 damage.",
          artSpriteNamed: "index_spark",
        }),
      },
      contextValue: AUTH_CTX,
    });
    expect(r.errors).toBeUndefined();
    expect(execGqlSpy).toHaveBeenCalledWith(expect.stringContaining("AuthorCardForRogueRun"), {
      input: {
        choiceId: "42",
        name: "Index Spark",
        cardType: "SPELL",
        manaCost: 0,
        attack: 0,
        hp: 0,
        description: "Deal 1 damage.",
        artSpriteNamed: "index_spark",
      },
    });
  });

  test("records telemetry when upstream rogue-run GraphQL fails", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    const upstreamErr = new Error("Rogue run unavailable");
    execGqlSpy.mockRejectedValueOnce(upstreamErr);

    const r = await graphql({
      schema,
      source: MUTATE_ROGUE,
      variableValues: { action: "start", payloadJson: JSON.stringify({ heroClass: "BLUE" }) },
      contextValue: AUTH_CTX,
    });
    expect(r.errors?.[0]?.message).toBe("Rogue run unavailable");
    expect(recordFailureSpy).toHaveBeenCalledWith(upstreamErr);
  });
});

describe("runAuthoringSandboxTests GraphQL integration", () => {
  const RUN_TESTS_MUTATION = `
    mutation RunAuthoringSandboxTests($projectId: ID!, $cardsMapJson: String, $testsMapJson: String, $fuzzGames: Int) {
      runAuthoringSandboxTests(projectId: $projectId, cardsMapJson: $cardsMapJson, testsMapJson: $testsMapJson, fuzzGames: $fuzzGames)
    }
  `;

  test("enforces authentication and guest rejection (rejectGuest)", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    const rUnauth = await graphql({
      schema,
      source: RUN_TESTS_MUTATION,
      variableValues: { projectId: "proj-1" },
      contextValue: { auth: null },
    });
    expect(rUnauth.errors?.[0]?.message).toMatch(/UNAUTHENTICATED/i);

    const rGuest = await graphql({
      schema,
      source: RUN_TESTS_MUTATION,
      variableValues: { projectId: "proj-1" },
      contextValue: {
        auth: { userSub: "guest-1", accessToken: "guest-tok", isGuest: true },
      },
    });
    expect(rGuest.errors?.[0]?.message).toMatch(/FORBIDDEN/i);
    expect(getProjectSpy).not.toHaveBeenCalled();
  });

  test("rejects missing projectId and missing project when requireGraphql is enabled", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    const rEmpty = await graphql({
      schema,
      source: RUN_TESTS_MUTATION,
      variableValues: { projectId: "" },
      contextValue: AUTH_CTX,
    });
    expect(rEmpty.errors?.[0]?.message).toMatch(/projectId is required/i);

    const baseCfg = serverConfig.getServerConfig();
    const cfgSpy = jest.spyOn(serverConfig, "getServerConfig").mockReturnValue({
      ...baseCfg,
      auth: { ...baseCfg.auth, requireGraphql: true },
    });
    try {
      getProjectSpy.mockResolvedValueOnce(null);
      const rMissing = await graphql({
        schema,
        source: RUN_TESTS_MUTATION,
        variableValues: { projectId: "missing-proj" },
        contextValue: AUTH_CTX,
      });
      expect(rMissing.errors?.[0]?.message).toMatch(/Project not found/i);
      expect(validateAndTestCardsSpy).not.toHaveBeenCalled();
      expect(recordUsageSpy).not.toHaveBeenCalled();
    } finally {
      cfgSpy.mockRestore();
    }
  });

  test("falls back to empty maps and default fuzzGames=5 when project is null and requireGraphql is false", async () => {
    const baseCfg = serverConfig.getServerConfig();
    const cfgSpy = jest.spyOn(serverConfig, "getServerConfig").mockReturnValue({
      ...baseCfg,
      auth: { ...baseCfg.auth, requireGraphql: false },
    });
    try {
      getProjectSpy.mockResolvedValueOnce(null);
      const report = makeSandboxReport({ sandboxBackend: "local-fallback", durationMs: 85 });
      validateAndTestCardsSpy.mockResolvedValueOnce(report);

      const schema = createAuthoringAgentGraphQLSchema();
      const r = await graphql({
        schema,
        source: RUN_TESTS_MUTATION,
        variableValues: { projectId: "local-proj" },
        contextValue: AUTH_CTX,
      });
      expect(r.errors).toBeUndefined();
      expect(JSON.parse(String(r.data?.runAuthoringSandboxTests))).toEqual(report);
      expect(validateAndTestCardsSpy).toHaveBeenCalledWith({
        cardsMap: {},
        testsMap: {},
        fuzzGames: 5,
      });
      expect(recordUsageSpy).toHaveBeenCalledWith(expect.any(AuthoringGraphQLDataClient), {
        userSub: "user-1",
        projectId: "local-proj",
        kind: "SANDBOX_EXEC",
        modelOrQueue: "local-fallback",
        sandboxMs: 85,
      });
    } finally {
      cfgSpy.mockRestore();
    }
  });

  test("uses project headRevision maps when request omits cardsMapJson/testsMapJson and prefers explicit payload maps", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    const headCards = { minion_fox: { name: "Fox", type: "MINION" } as any };
    const headTests = { test_fox: "assertTrue(true);" };
    getProjectSpy.mockResolvedValueOnce({
      id: "proj-1",
      ownerSub: "user-1",
      headRevision: { cardsMap: headCards, testsMap: headTests },
    } as any);
    const report = makeSandboxReport({
      sandboxBackend: "kubernetes-agent-sandbox",
      durationMs: 610,
    });
    validateAndTestCardsSpy.mockResolvedValueOnce(report);

    const r1 = await graphql({
      schema,
      source: RUN_TESTS_MUTATION,
      variableValues: { projectId: "proj-1" },
      contextValue: AUTH_CTX,
    });
    expect(r1.errors).toBeUndefined();
    expect(JSON.parse(String(r1.data?.runAuthoringSandboxTests))).toEqual(report);
    expect(validateAndTestCardsSpy).toHaveBeenCalledWith({
      cardsMap: headCards,
      testsMap: headTests,
      fuzzGames: 5,
    });

    const reqCards = { spell_spark: { name: "Index Spark", type: "SPELL" } as any };
    const reqTests = { test_spark: "assertEquals(1, 2);" };
    getProjectSpy.mockResolvedValueOnce({
      id: "proj-2",
      ownerSub: "user-1",
      headRevision: { cardsMap: {}, testsMap: {} },
    } as any);
    const failedReport = makeSandboxReport({
      status: "FAILED",
      sandboxBackend: "kubernetes-agent-sandbox",
      durationMs: 930,
      testAssertions: [
        { name: "test_spark", passed: false, durationMs: 45, message: "Expected 1 but got 2" },
      ],
    });
    validateAndTestCardsSpy.mockResolvedValueOnce(failedReport);

    const r2 = await graphql({
      schema,
      source: RUN_TESTS_MUTATION,
      variableValues: {
        projectId: "proj-2",
        cardsMapJson: JSON.stringify(reqCards),
        testsMapJson: JSON.stringify(reqTests),
        fuzzGames: 12,
      },
      contextValue: AUTH_CTX,
    });
    expect(r2.errors).toBeUndefined();
    expect(JSON.parse(String(r2.data?.runAuthoringSandboxTests))).toEqual(failedReport);
    expect(validateAndTestCardsSpy).toHaveBeenLastCalledWith({
      cardsMap: reqCards,
      testsMap: reqTests,
      fuzzGames: 12,
    });
  });
});

describe("stopAuthoringChatRun & authoringChatStream GraphQL subscription integration", () => {
  const STOP_MUTATION =
    "mutation StopAuthoringChatRun($threadId: ID!) { stopAuthoringChatRun(threadId: $threadId) }";
  const STREAM_SUBSCRIPTION = parse(`
    subscription AuthoringChatStream($threadId: ID!, $messageId: ID!) {
      authoringChatStream(threadId: $threadId, messageId: $messageId) {
        sequence
        chunkJson
      }
    }
  `);

  test("stopAuthoringChatRun checks message ownership/edit access and returns boolean", async () => {
    const schema = createAuthoringAgentGraphQLSchema({
      stopActiveRunFn: stopActiveRun,
      followRunFn: followRun,
    });

    canReadThreadSpy.mockResolvedValueOnce(true);
    getThreadMessagesSpy.mockResolvedValue([
      { id: "msg-active", authorSub: "user-1" } as any,
    ]);
    mockStopActiveRun.mockImplementationOnce(
      async (_threadId: string, canStop: (active: string) => Promise<boolean>) =>
        canStop("msg-active")
    );

    const rOwner = await graphql({
      schema,
      source: STOP_MUTATION,
      variableValues: { threadId: "thread-1" },
      contextValue: AUTH_CTX,
    });
    expect(rOwner.errors).toBeUndefined();
    expect(rOwner.data?.stopAuthoringChatRun).toBe(true);

    // Viewer cannot stop runs -> FORBIDDEN
    canReadThreadSpy.mockResolvedValueOnce(true);
    getThreadMessagesSpy.mockResolvedValue([
      { id: "msg-active", authorSub: "other-user" } as any,
    ]);
    const rViewer = await graphql({
      schema,
      source: STOP_MUTATION,
      variableValues: { threadId: "thread-1" },
      contextValue: AUTH_CTX,
    });
    expect(rViewer.errors?.[0]?.message).toMatch(/FORBIDDEN/i);

    // Editor/co-author CAN stop an active run in the shared thread, and receives false when no run is active
    canReadThreadSpy.mockResolvedValueOnce(true);
    getThreadMessagesSpy.mockResolvedValue([
      { id: "msg-prior", authorSub: "user-1" } as any,
      { id: "msg-active", authorSub: "other-user" } as any,
    ]);
    mockStopActiveRun.mockImplementationOnce(
      async (_threadId: string, canStop: (active: string) => Promise<boolean>) =>
        canStop("msg-active")
    );

    const rCoAuthor = await graphql({
      schema,
      source: STOP_MUTATION,
      variableValues: { threadId: "thread-1" },
      contextValue: AUTH_CTX,
    });
    expect(rCoAuthor.errors).toBeUndefined();
    expect(rCoAuthor.data?.stopAuthoringChatRun).toBe(true);

    canReadThreadSpy.mockResolvedValueOnce(true);
    mockStopActiveRun.mockResolvedValueOnce(false);
    const rIdle = await graphql({
      schema,
      source: STOP_MUTATION,
      variableValues: { threadId: "thread-1" },
      contextValue: AUTH_CTX,
    });
    expect(rIdle.errors).toBeUndefined();
    expect(rIdle.data?.stopAuthoringChatRun).toBe(false);
  });

  test("authoringChatStream rejects unauthorized callers and yields UIMessageChunks with clean abort on unsubscribe", async () => {
    const schema = createAuthoringAgentGraphQLSchema({
      followRunFn: followRun,
      stopActiveRunFn: stopActiveRun,
    });

    canReadThreadSpy.mockResolvedValueOnce(false);
    let forbiddenMessage = "";
    try {
      const forbiddenSub = await subscribe({
        schema,
        document: STREAM_SUBSCRIPTION,
        variableValues: { threadId: "t-secret", messageId: "m-1" },
        contextValue: AUTH_CTX,
      });
      if (Symbol.asyncIterator in forbiddenSub) {
        const first = await forbiddenSub[Symbol.asyncIterator]().next();
        forbiddenMessage = first.value?.errors?.[0]?.message ?? "";
      } else {
        forbiddenMessage = forbiddenSub.errors?.[0]?.message ?? "";
      }
    } catch (err) {
      forbiddenMessage = err instanceof Error ? err.message : String(err);
    }
    expect(forbiddenMessage).toMatch(/NOT_FOUND/i);
    expect(mockFollowRun).not.toHaveBeenCalled();

    canReadThreadSpy.mockResolvedValueOnce(true);
    let capturedSignal: AbortSignal | undefined;
    const expectedChunks: UIMessageChunk[] = [
      { type: "start", messageId: "m-42" },
      { type: "text-start", id: "txt-1" },
      { type: "text-delta", id: "txt-1", delta: "Hello workshop" },
      { type: "text-end", id: "txt-1" },
      { type: "finish" },
    ];
    mockFollowRun.mockImplementationOnce(
      async (_client: unknown, _threadId: string, _messageId: string, signal: AbortSignal) => {
        capturedSignal = signal;
        async function* gen() {
          for (const chunk of expectedChunks) {
            yield chunk;
          }
        }
        return gen();
      }
    );

    const sub = await subscribe({
      schema,
      document: STREAM_SUBSCRIPTION,
      variableValues: { threadId: "t-1", messageId: "m-42" },
      contextValue: AUTH_CTX,
    });
    expect(Symbol.asyncIterator in sub).toBe(true);
    const received: UIMessageChunk[] = [];
    for await (const item of sub as AsyncIterable<{
      data?: { authoringChatStream: { sequence: number; chunkJson: string } };
    }>) {
      received.push(JSON.parse(item.data!.authoringChatStream.chunkJson) as UIMessageChunk);
    }
    expect(received).toEqual(expectedChunks);
    expect(capturedSignal?.aborted).toBe(true);
  });
});
