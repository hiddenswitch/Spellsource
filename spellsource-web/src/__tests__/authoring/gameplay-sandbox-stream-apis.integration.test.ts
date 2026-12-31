/** @jest-environment node */
import { EventEmitter } from "node:events";
import type { NextApiRequest, NextApiResponse } from "next";
import type { UIMessageChunk } from "ai";
import { pipeUIMessageStreamToResponse } from "ai";
import rogueRunHandler from "../../pages/api/authoring/rogue-run";
import sandboxTestHandler from "../../pages/api/authoring/sandbox-test";
import chatStreamHandler, { config as chatStreamConfig } from "../../pages/api/authoring/chat-stream";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../server/authoring/k8s-sandbox-client";
import { AuthoringQuotaManager } from "../../server/authoring/quotas";
import { requireAuthoringApiAuth } from "../../server/authoring/request-auth";
import { followRun, stopActiveRun } from "../../server/authoring/chat-runs";
import * as serverConfig from "../../server/config";
import * as tracing from "../../server/telemetry/tracing";
import type { SandboxValidationReport } from "../../lib/authoring-types";

jest.mock("../../server/authoring/request-auth", () => {
  const actual = jest.requireActual("../../server/authoring/request-auth");
  return {
    ...actual,
    requireAuthoringApiAuth: jest.fn(),
  };
});

jest.mock("ai", () => ({
  pipeUIMessageStreamToResponse: jest.fn(),
}));

jest.mock("../../server/authoring/chat-runs", () => {
  const actual = jest.requireActual("../../server/authoring/chat-runs");
  return {
    ...actual,
    followRun: jest.fn(),
    stopActiveRun: jest.fn(),
  };
});

const mockAuth = requireAuthoringApiAuth as jest.Mock;
const mockPipeStream = pipeUIMessageStreamToResponse as jest.Mock;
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

function makeRes() {
  const emitter = new EventEmitter();
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown;
  let ended = false;
  const res = {
    setHeader: jest.fn((k: string, v: string) => {
      headers[k] = v;
    }),
    status: jest.fn((code: number) => {
      statusCode = code;
      return res;
    }),
    json: jest.fn((payload: unknown) => {
      body = payload;
      ended = true;
      return res;
    }),
    end: jest.fn(() => {
      ended = true;
      return res;
    }),
    on: jest.fn((event: string, listener: (...args: unknown[]) => void) => {
      emitter.on(event, listener);
      return res;
    }),
    emit: (event: string, ...args: unknown[]) => emitter.emit(event, ...args),
  } as unknown as NextApiResponse & { emit: (event: string, ...args: unknown[]) => boolean };
  return {
    res,
    emit: (event: string, ...args: unknown[]) => emitter.emit(event, ...args),
    get: () => ({ headers, statusCode, body, ended }),
  };
}

function makeAuthMockWithMethodCheck(
  authResult: { userSub: string; accessToken: string } | null = {
    userSub: "user-1",
    accessToken: "tok-1",
  }
) {
  return async (
    req: NextApiRequest,
    res: NextApiResponse,
    options?: { allowedMethods?: string[] }
  ) => {
    if (options?.allowedMethods?.length && !options.allowedMethods.includes(req.method ?? "")) {
      res.status(405).json({ error: "Method not allowed" });
      return null;
    }
    if (!authResult) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    return authResult;
  };
}

function makeSandboxReport(overrides: Partial<SandboxValidationReport> = {}): SandboxValidationReport {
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
  mockAuth.mockImplementation(makeAuthMockWithMethodCheck());
  recordUsageSpy.mockResolvedValue(undefined);
});

describe("/api/authoring/rogue-run integration", () => {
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

  test("enforces authz and allowedMethods (GET, POST) with allowDevAnonymous", async () => {
    const rMethod = makeRes();
    await rogueRunHandler({ method: "DELETE" } as NextApiRequest, rMethod.res);
    expect(rMethod.get().statusCode).toBe(405);
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), rMethod.res, {
      allowedMethods: ["GET", "POST"],
      allowDevAnonymous: true,
    });
    expect(execGqlSpy).not.toHaveBeenCalled();

    mockAuth.mockImplementationOnce(makeAuthMockWithMethodCheck(null));
    const rUnauth = makeRes();
    await rogueRunHandler({ method: "GET" } as NextApiRequest, rUnauth.res);
    expect(rUnauth.get().statusCode).toBe(401);
    expect(execGqlSpy).not.toHaveBeenCalled();
  });

  test("GET returns active rogueRun or null when none exists", async () => {
    execGqlSpy.mockResolvedValueOnce({ currentRogueRun: sampleRun });
    const r1 = makeRes();
    await rogueRunHandler({ method: "GET" } as NextApiRequest, r1.res);
    expect(r1.get().statusCode).toBe(200);
    expect(r1.get().body).toEqual({ rogueRun: sampleRun });

    execGqlSpy.mockResolvedValueOnce({ currentRogueRun: undefined });
    const r2 = makeRes();
    await rogueRunHandler({ method: "GET" } as NextApiRequest, r2.res);
    expect(r2.get().statusCode).toBe(200);
    expect(r2.get().body).toEqual({ rogueRun: null });
  });

  test("POST action=start normalizes heroClass and defaults to BLUE", async () => {
    execGqlSpy.mockResolvedValueOnce({ startRogueRun: { ...sampleRun, heroClass: "RED" } });
    const r1 = makeRes();
    await rogueRunHandler(
      { method: "POST", body: JSON.stringify({ action: "start", heroClass: "  red " }) } as NextApiRequest,
      r1.res
    );
    expect(r1.get().statusCode).toBe(200);
    expect(r1.get().body).toEqual({ rogueRun: { ...sampleRun, heroClass: "RED" } });
    expect(execGqlSpy).toHaveBeenCalledWith(
      expect.stringContaining("StartAuthoringRogueRun"),
      { heroClass: "RED" }
    );

    execGqlSpy.mockResolvedValueOnce({ startRogueRun: sampleRun });
    const r2 = makeRes();
    await rogueRunHandler({ method: "POST", body: { action: "start" } } as NextApiRequest, r2.res);
    expect(r2.get().statusCode).toBe(200);
    expect(execGqlSpy).toHaveBeenLastCalledWith(
      expect.stringContaining("StartAuthoringRogueRun"),
      { heroClass: "BLUE" }
    );
  });

  test("POST author_card rejects 409 when no active run, no open choice, or non-equipment choice", async () => {
    execGqlSpy.mockResolvedValueOnce({ currentRogueRun: null });
    const rNoRun = makeRes();
    await rogueRunHandler({ method: "POST", body: { name: "Sunblade" } } as NextApiRequest, rNoRun.res);
    expect(rNoRun.get().statusCode).toBe(409);
    expect((rNoRun.get().body as { error: string }).error).toMatch(/No active Rogue Run found/i);

    execGqlSpy.mockResolvedValueOnce({
      currentRogueRun: { id: "run-5", state: "IN_MATCH", currentChoice: null },
    });
    const rNoChoice = makeRes();
    await rogueRunHandler(
      { method: "POST", body: { name: "Sunblade" } } as NextApiRequest,
      rNoChoice.res
    );
    expect(rNoChoice.get().statusCode).toBe(409);
    expect((rNoChoice.get().body as { error: string }).error).toContain("Active Rogue Run #run-5");
    expect((rNoChoice.get().body as { error: string }).error).toContain("IN_MATCH");

    execGqlSpy.mockResolvedValueOnce({
      currentRogueRun: {
        id: "run-5",
        state: "CHOOSE_REWARD",
        currentChoice: { id: "choice-2", type: "CARD_PACK" },
      },
    });
    const rWrongType = makeRes();
    await rogueRunHandler(
      { method: "POST", body: { name: "Sunblade" } } as NextApiRequest,
      rWrongType.res
    );
    expect(rWrongType.get().statusCode).toBe(409);
    expect((rWrongType.get().body as { error: string }).error).toMatch(/equipment or treasure/i);
  });

  test("POST author_card validates required card name (400)", async () => {
    const rEmpty = makeRes();
    await rogueRunHandler(
      { method: "POST", body: { choiceId: "choice-7", name: "   " } } as NextApiRequest,
      rEmpty.res
    );
    expect(rEmpty.get().statusCode).toBe(400);
    expect(rEmpty.get().body).toEqual({ error: "Card name is required" });
    expect(execGqlSpy).not.toHaveBeenCalled();

    const rMissing = makeRes();
    await rogueRunHandler(
      { method: "POST", body: { choiceId: 7 } } as NextApiRequest,
      rMissing.res
    );
    expect(rMissing.get().statusCode).toBe(400);
    expect(rMissing.get().body).toEqual({ error: "Card name is required" });
  });

  test("POST author_card resolves choice from active run and applies defaults when optional fields omitted", async () => {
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

    const r = makeRes();
    await rogueRunHandler(
      { method: "POST", body: { action: "author_card", name: "  Ember Fox  " } } as NextApiRequest,
      r.res
    );
    expect(r.get().statusCode).toBe(200);
    expect(r.get().body).toEqual({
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

  test("POST author_card uses explicit choiceId and preserves zero-valued numeric stats", async () => {
    execGqlSpy.mockResolvedValueOnce({
      authorRogueChoiceCard: {
        cardId: "spell_spark",
        cardJson: JSON.stringify({ name: "Index Spark" }),
        rogueRun: sampleRun,
      },
    });

    const r = makeRes();
    await rogueRunHandler(
      {
        method: "POST",
        body: {
          choiceId: 42,
          name: "Index Spark",
          cardType: "spell",
          manaCost: 0,
          attack: 0,
          hp: 0,
          description: "Deal 1 damage.",
          artSpriteNamed: "index_spark",
        },
      } as NextApiRequest,
      r.res
    );
    expect(r.get().statusCode).toBe(200);
    expect(execGqlSpy).toHaveBeenCalledTimes(1);
    expect(execGqlSpy).toHaveBeenCalledWith(
      expect.stringContaining("AuthorCardForRogueRun"),
      {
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
      }
    );
  });

  test("sanitizes upstream failures into 400 and records telemetry", async () => {
    const upstreamErr = new Error("Postgres relation rogue_runs failed at 10.0.0.4");
    execGqlSpy.mockRejectedValueOnce(upstreamErr);

    const r = makeRes();
    await rogueRunHandler(
      { method: "POST", body: { action: "start", heroClass: "BLUE" } } as NextApiRequest,
      r.res
    );
    expect(r.get().statusCode).toBe(400);
    expect(r.get().body).toEqual({ error: "Could not add this card to the run." });
    expect(JSON.stringify(r.get().body)).not.toContain("Postgres");
    expect(recordFailureSpy).toHaveBeenCalledWith(upstreamErr);
  });
});

describe("/api/authoring/sandbox-test integration", () => {
  test("enforces POST-only method validation, authentication, guest rejection, and fuzzGames cap", async () => {
    const rMethod = makeRes();
    await sandboxTestHandler({ method: "GET" } as NextApiRequest, rMethod.res);
    expect(rMethod.get().statusCode).toBe(405);
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), rMethod.res, {
      allowedMethods: ["POST"],
      rejectGuest: true,
    });
    expect(getProjectSpy).not.toHaveBeenCalled();

    mockAuth.mockImplementationOnce(makeAuthMockWithMethodCheck(null));
    const rUnauth = makeRes();
    await sandboxTestHandler({ method: "POST", body: { projectId: "proj-1" } } as NextApiRequest, rUnauth.res);
    expect(rUnauth.get().statusCode).toBe(401);
    expect(getProjectSpy).not.toHaveBeenCalled();
  });

  test("returns 400 when projectId is missing", async () => {
    const r = makeRes();
    await sandboxTestHandler({ method: "POST", body: {} } as NextApiRequest, r.res);
    expect(r.get().statusCode).toBe(400);
    expect(r.get().body).toEqual({ error: "projectId is required" });
    expect(getProjectSpy).not.toHaveBeenCalled();
  });

  test("returns 404 when project is missing and requireGraphql is enabled", async () => {
    const baseCfg = serverConfig.getServerConfig();
    const cfgSpy = jest.spyOn(serverConfig, "getServerConfig").mockReturnValue({
      ...baseCfg,
      auth: { ...baseCfg.auth, requireGraphql: true },
    });
    try {
      getProjectSpy.mockResolvedValueOnce(null);
      const r = makeRes();
      await sandboxTestHandler(
        { method: "POST", body: { projectId: "missing-proj" } } as NextApiRequest,
        r.res
      );
      expect(r.get().statusCode).toBe(404);
      expect(r.get().body).toEqual({ error: "Project not found" });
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

      const r = makeRes();
      await sandboxTestHandler(
        { method: "POST", body: { projectId: "local-proj" } } as NextApiRequest,
        r.res
      );
      expect(r.get().statusCode).toBe(200);
      expect(r.get().body).toEqual({ report });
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

  test("uses project headRevision maps when request omits cardsMap/testsMap and records sandbox quota usage", async () => {
    const headCards = { minion_fox: { name: "Fox", type: "MINION" } as any };
    const headTests = { test_fox: "assertTrue(true);" };
    getProjectSpy.mockResolvedValueOnce({
      id: "proj-1",
      headRevision: { cardsMap: headCards, testsMap: headTests },
    } as any);
    const report = makeSandboxReport({
      sandboxBackend: "kubernetes-agent-sandbox",
      durationMs: 610,
    });
    validateAndTestCardsSpy.mockResolvedValueOnce(report);

    const r = makeRes();
    await sandboxTestHandler(
      { method: "POST", body: { projectId: "proj-1" } } as NextApiRequest,
      r.res
    );
    expect(r.get().statusCode).toBe(200);
    expect(r.get().body).toEqual({ report });
    expect(validateAndTestCardsSpy).toHaveBeenCalledWith({
      cardsMap: headCards,
      testsMap: headTests,
      fuzzGames: 5,
    });
    expect(recordUsageSpy).toHaveBeenCalledWith(expect.any(AuthoringGraphQLDataClient), {
      userSub: "user-1",
      projectId: "proj-1",
      kind: "SANDBOX_EXEC",
      modelOrQueue: "kubernetes-agent-sandbox",
      sandboxMs: 610,
    });
  });

  test("prefers request payload cardsMap, testsMap, and fuzzGames over headRevision and returns failing reports cleanly", async () => {
    const reqCards = { spell_spark: { name: "Index Spark", type: "SPELL" } as any };
    const reqTests = { test_spark: "assertEquals(1, 2);" };
    getProjectSpy.mockResolvedValueOnce({
      id: "proj-2",
      headRevision: { cardsMap: {}, testsMap: {} },
    } as any);
    const failedReport = makeSandboxReport({
      status: "FAILED",
      sandboxBackend: "kubernetes-agent-sandbox",
      durationMs: 930,
      testAssertions: [
        {
          name: "test_spark",
          passed: false,
          durationMs: 45,
          message: "Expected 1 but got 2",
        },
      ],
    });
    validateAndTestCardsSpy.mockResolvedValueOnce(failedReport);

    const r = makeRes();
    await sandboxTestHandler(
      {
        method: "POST",
        body: JSON.stringify({
          projectId: "proj-2",
          cardsMap: reqCards,
          testsMap: reqTests,
          fuzzGames: 12,
        }),
      } as NextApiRequest,
      r.res
    );
    expect(r.get().statusCode).toBe(200);
    expect(r.get().body).toEqual({ report: failedReport });
    expect(validateAndTestCardsSpy).toHaveBeenCalledWith({
      cardsMap: reqCards,
      testsMap: reqTests,
      fuzzGames: 12,
    });
    expect(recordUsageSpy).toHaveBeenCalledWith(expect.any(AuthoringGraphQLDataClient), {
      userSub: "user-1",
      projectId: "proj-2",
      kind: "SANDBOX_EXEC",
      modelOrQueue: "kubernetes-agent-sandbox",
      sandboxMs: 930,
    });
  });
});

describe("/api/authoring/chat-stream integration", () => {
  test("exports responseLimit: false config", () => {
    expect(chatStreamConfig).toEqual({ api: { responseLimit: false } });
  });

  test("always sets Cache-Control: private, no-store and enforces authz & GET/DELETE methods", async () => {
    const rMethod = makeRes();
    await chatStreamHandler({ method: "POST", query: {} } as unknown as NextApiRequest, rMethod.res);
    expect(rMethod.get().headers["Cache-Control"]).toBe("private, no-store");
    expect(rMethod.get().statusCode).toBe(405);
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), rMethod.res, {
      allowedMethods: ["GET", "DELETE"],
    });

    mockAuth.mockImplementationOnce(makeAuthMockWithMethodCheck(null));
    const rUnauth = makeRes();
    await chatStreamHandler(
      { method: "GET", query: { threadId: "t-1", messageId: "m-1" } } as unknown as NextApiRequest,
      rUnauth.res
    );
    expect(rUnauth.get().headers["Cache-Control"]).toBe("private, no-store");
    expect(rUnauth.get().statusCode).toBe(401);
  });

  test("validates query params: requires threadId for GET/DELETE and messageId for GET", async () => {
    const rNoThread = makeRes();
    await chatStreamHandler(
      { method: "DELETE", query: {} } as unknown as NextApiRequest,
      rNoThread.res
    );
    expect(rNoThread.get().statusCode).toBe(400);
    expect(rNoThread.get().body).toEqual({ error: "Choose a conversation and response." });

    const rArrayThread = makeRes();
    await chatStreamHandler(
      { method: "GET", query: { threadId: ["t-1", "t-2"], messageId: "m-1" } } as unknown as NextApiRequest,
      rArrayThread.res
    );
    expect(rArrayThread.get().statusCode).toBe(400);

    const rNoMsgOnGet = makeRes();
    await chatStreamHandler(
      { method: "GET", query: { threadId: "t-1" } } as unknown as NextApiRequest,
      rNoMsgOnGet.res
    );
    expect(rNoMsgOnGet.get().statusCode).toBe(400);
    expect(rNoMsgOnGet.get().body).toEqual({ error: "Choose a conversation and response." });
  });

  test("DELETE checks message ownership via stopActiveRun and returns 202 when stopped or 404 otherwise", async () => {
    getThreadMessagesSpy.mockResolvedValueOnce([
      { id: "msg-active", authorSub: "user-1" } as any,
    ]);
    mockStopActiveRun.mockImplementationOnce(
      async (_threadId: string, canStop: (active: string) => Promise<boolean>) => {
        return canStop("msg-active");
      }
    );

    const rOwner = makeRes();
    await chatStreamHandler(
      { method: "DELETE", query: { threadId: "thread-1" } } as unknown as NextApiRequest,
      rOwner.res
    );
    expect(rOwner.get().statusCode).toBe(202);
    expect(rOwner.get().ended).toBe(true);
    expect(getThreadMessagesSpy).toHaveBeenCalledWith("thread-1");

    getThreadMessagesSpy.mockResolvedValueOnce([
      { id: "msg-active", authorSub: "other-user" } as any,
    ]);
    mockStopActiveRun.mockImplementationOnce(
      async (_threadId: string, canStop: (active: string) => Promise<boolean>) => {
        return canStop("msg-active");
      }
    );

    const rOther = makeRes();
    await chatStreamHandler(
      { method: "DELETE", query: { threadId: "thread-1" } } as unknown as NextApiRequest,
      rOther.res
    );
    expect(rOther.get().statusCode).toBe(404);
    expect(rOther.get().ended).toBe(true);
  });

  test("GET returns 404 when caller cannot read thread and 204 when no resumable run exists", async () => {
    canReadThreadSpy.mockResolvedValueOnce(false);
    const rForbidden = makeRes();
    await chatStreamHandler(
      { method: "GET", query: { threadId: "t-secret", messageId: "m-1" } } as unknown as NextApiRequest,
      rForbidden.res
    );
    expect(rForbidden.get().statusCode).toBe(404);
    expect(rForbidden.get().ended).toBe(true);
    expect(mockFollowRun).not.toHaveBeenCalled();

    canReadThreadSpy.mockResolvedValueOnce(true);
    mockFollowRun.mockResolvedValueOnce(null);
    const rGone = makeRes();
    await chatStreamHandler(
      { method: "GET", query: { threadId: "t-1", messageId: "m-missing" } } as unknown as NextApiRequest,
      rGone.res
    );
    expect(rGone.get().statusCode).toBe(204);
    expect(rGone.get().ended).toBe(true);
    expect(mockPipeStream).not.toHaveBeenCalled();
  });

  test("GET pipes resumable SSE stream with x-resumable-stream-id header and aborts on response close", async () => {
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

    const r = makeRes();
    await chatStreamHandler(
      { method: "GET", query: { threadId: "t-1", messageId: "m-42" } } as unknown as NextApiRequest,
      r.res
    );

    expect(r.get().headers["Cache-Control"]).toBe("private, no-store");
    expect(mockPipeStream).toHaveBeenCalledTimes(1);
    const pipeArg = mockPipeStream.mock.calls[0][0];
    expect(pipeArg.response).toBe(r.res);
    expect(pipeArg.headers).toEqual({ "x-resumable-stream-id": "m-42" });
    expect(pipeArg.keepAliveMs).toBe(15_000);

    // Consume the ReadableStream produced by chunkStream() to verify chunks flow through intact
    const reader = (pipeArg.stream as ReadableStream<UIMessageChunk>).getReader();
    const received: UIMessageChunk[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received.push(value);
    }
    expect(received).toEqual(expectedChunks);

    // Verify client disconnect aborts the signal passed to followRun
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal!.aborted).toBe(false);
    r.emit("close");
    expect(capturedSignal!.aborted).toBe(true);
  });
});
