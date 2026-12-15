/** @jest-environment node */
import {
  cancelComfyPrompt,
  readComfyOutputs,
  submitComfyGraph,
  waitForComfy,
} from "../../server/comfy-client";
import { queryEngineSource } from "../../server/authoring/engine-source";
import { ChatRun, followRun, shutdownActiveRuns } from "../../server/authoring/chat-runs";
import { restoreAuthoringMessages } from "../../lib/authoring-chat-history";
import { savedPartsFromChunks } from "../../lib/authoring-chat-stream";
import { sanitizeWorkshopErrorText } from "../../lib/authoring-error-display";
import type { AuthoringStreamEventRecord } from "../../lib/authoring-types";
import type { AuthoringChatMessageRecord } from "../../server/authoring/graphql-data-client";

const originalFetch = global.fetch;
const originalAuthMode = process.env.COMFY_AUTH_MODE;

beforeEach(() => {
  process.env.COMFY_AUTH_MODE = "exchange";
});

afterEach(() => {
  if (originalAuthMode === undefined) delete process.env.COMFY_AUTH_MODE;
  else process.env.COMFY_AUTH_MODE = originalAuthMode;
  global.fetch = originalFetch;
  jest.useRealTimers();
});

const credential = (token: string) =>
  Response.json({ access_token: token, expires_in: 120, token_type: "Bearer" });

const advance = (ms: number) =>
  (jest as unknown as { advanceTimersByTimeAsync(ms: number): Promise<void> }).advanceTimersByTimeAsync(ms);

const HISTORICAL_MASTRA_ERROR_JSON = JSON.stringify({
  name: "Error",
  message: "fetch failed",
  id: "TOOL_EXECUTION_FAILED",
  domain: "TOOL",
  category: "USER",
  details: {
    errorMessage: "[Tool:inspect_comfy] - fetch failed",
    argsJson: "{}",
    model: "gpt-5.4",
  },
  cause: {
    name: "ConnectTimeoutError",
    code: "UND_ERR_CONNECT_TIMEOUT",
    message:
      "Connect Timeout Error (attempted address: art-access.spellsource.svc.cluster.local:8188, timeout: 10000ms)",
  },
});

describe("Art gateway transient resilience and upstream GPU cancellation", () => {
  test("submitComfyGraph retries ECONNREFUSED and 503 after /health readiness and reports promptId in onProgress", async () => {
    jest.useFakeTimers();
    const promptId = "20b3b142-a9a9-4985-afb1-f89b7844e352";
    const connRefused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });

    const request = jest
      .fn()
      .mockResolvedValueOnce(credential("tok-1"))
      .mockRejectedValueOnce(connRefused)
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "ok" }), { status: 200 }))
      .mockResolvedValueOnce(
        Response.json({ status: "starting", upstream: "art-comfy-frontend" }, { status: 503 })
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "ok" }), { status: 200 }))
      .mockResolvedValueOnce(Response.json({ prompt_id: promptId }, { status: 202 }));

    global.fetch = request;
    const progressEvents: unknown[] = [];
    const pending = submitComfyGraph(
      { "1": { class_type: "SaveImage", inputs: {} } },
      { accessToken: "sess-1", onProgress: (p) => progressEvents.push(p) }
    );
    await advance(15_000);
    expect(await pending).toBe(promptId);
    expect(progressEvents).toContainEqual({ stage: "waiting", promptId });

    // Verify savedPartsFromChunks preserves promptId across later progress updates
    const saved = savedPartsFromChunks([
      { type: "tool-input-available", toolCallId: "t1", toolName: "run_comfy_workflow", input: {} },
      { type: "message-metadata", messageMetadata: { activity: { t1: { progress: { stage: "waiting", promptId } } } } },
      { type: "message-metadata", messageMetadata: { activity: { t1: { progress: { stage: "drawing", step: 2, steps: 8 } } } } },
    ]);
    expect(saved[0]).toMatchObject({
      progress: { stage: "drawing", step: 2, steps: 8, promptId },
    });
  });

  test("readComfyOutputs recovers from internal TimeoutError, ECONNRESET, and HTTP 502/503/504", async () => {
    jest.useFakeTimers();
    const promptId = "83af028b-3915-4f57-a3ff-e685447e39be";
    const internalTimeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const connReset = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });

    const request = jest
      .fn()
      .mockResolvedValueOnce(credential("tok-read"))
      .mockRejectedValueOnce(internalTimeout)
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockRejectedValueOnce(connReset)
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockResolvedValueOnce(new Response("Bad Gateway", { status: 502 }))
      .mockResolvedValueOnce(new Response("OK", { status: 200 }))
      .mockResolvedValueOnce(Response.json({ save: { images: [{ filename: "ok.png" }] } }, { status: 200 }));

    global.fetch = request;
    const pending = readComfyOutputs(promptId, { accessToken: "sess-read" });
    await advance(20_000);
    expect(await pending).toEqual({ save: { images: [{ filename: "ok.png" }] } });
  });

  test("waitForComfy immediately dispatches DELETE /api/v1/prompts/{id} when signal aborts", async () => {
    jest.useFakeTimers();
    const promptId = "99af028b-3915-4f57-a3ff-e685447e39be";
    const controller = new AbortController();

    const request = jest
      .fn()
      .mockResolvedValueOnce(credential("tok-cancel"))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ cancelled: true }, { status: 200 }));

    global.fetch = request;
    const waiting = waitForComfy(promptId, Date.now() + 60_000, {
      accessToken: "sess-cancel",
      signal: controller.signal,
    });
    const caught = waiting.catch((e) => e);
    await advance(100);
    controller.abort(new DOMException("Stopped", "AbortError"));
    await advance(50);
    const err = await caught;
    expect(err).toMatchObject({ name: "AbortError" });

    const deleteCalls = request.mock.calls.filter(
      ([url, init]) => String(url).endsWith(`/api/v1/prompts/${promptId}`) && init?.method === "DELETE"
    );
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0][1].headers.Authorization).toBe("Bearer tok-cancel");
  });

  test("cancelComfyPrompt uses a fresh timeout independent of already-aborted caller signals", async () => {
    const promptId = "77af028b-3915-4f57-a3ff-e685447e39be";
    const request = jest
      .fn()
      .mockResolvedValueOnce(credential("tok-direct"))
      .mockResolvedValueOnce(Response.json({ cancelled: true }, { status: 200 }));
    global.fetch = request;

    expect(await cancelComfyPrompt(promptId, { accessToken: "sess-direct" })).toBe(true);
    expect(request.mock.calls[1][1].method).toBe("DELETE");
    expect(request.mock.calls[1][1].signal.aborted).toBe(false);
  });
});

describe("Engine source transient retry and hostname sanitization", () => {
  test("queryEngineSource retries ECONNREFUSED and sanitizes unreachable internal cluster addresses", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), {
      cause: {
        code: "ECONNREFUSED",
        message: "connect ECONNREFUSED spellsource-authoring-source.appmana.svc.cluster.local:8080",
      },
    });
    global.fetch = jest.fn().mockRejectedValue(refused);

    let caught: Error | undefined;
    try {
      await queryEngineSource("search", { q: "DamageSpell" }, "abc1234");
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeDefined();
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(caught!.message).not.toContain("svc.cluster.local");
    expect(JSON.stringify(caught)).not.toContain("svc.cluster.local");
    expect((caught as { cause?: unknown }).cause).toBeUndefined();
  });
});

describe("Tool error sanitization & graceful shutdown / orphan recovery", () => {
  test("sanitizeWorkshopErrorText converts Mastra JSON blobs and strips internal cluster addresses", () => {
    const formatted = sanitizeWorkshopErrorText(HISTORICAL_MASTRA_ERROR_JSON);
    expect(formatted).toBe("Workshop couldn't connect to the art service. Please try again shortly.");
    expect(formatted).not.toContain("svc.cluster.local");
    expect(formatted).not.toContain("{");

    const rawClusterLeak =
      "Error connecting to http://art-access.spellsource.svc.cluster.local:8188/object_info (10.43.12.99:8188)";
    const stripped = sanitizeWorkshopErrorText(rawClusterLeak);
    expect(stripped).not.toContain("svc.cluster.local");
    expect(stripped).not.toContain("10.43.12.99");
  });

  test("ChatRun sanitizes incoming Mastra tool-output-error chunks before storing stream events", async () => {
    const events: AuthoringStreamEventRecord[] = [];
    const run = await ChatRun.claim({
      threadId: "thread-err-clean",
      projectId: "proj-1",
      messageId: "msg-err-clean",
      gqlClient: {
        appendStreamEvents: async (batch) => {
          events.push(...batch);
        },
      },
    });
    run.append({ type: "tool-input-available", toolCallId: "tc-1", toolName: "inspect_comfy", input: {} });
    run.append({ type: "tool-output-error", toolCallId: "tc-1", errorText: HISTORICAL_MASTRA_ERROR_JSON });
    await run.flush();
    await run.finish();

    expect(JSON.stringify(events)).not.toContain("svc.cluster.local");
    expect(JSON.stringify(events)).not.toContain("TOOL_EXECUTION_FAILED");
    expect(run.savedParts()[0]).toMatchObject({
      type: "tool-error",
      errorText: "Workshop couldn't connect to the art service. Please try again shortly.",
    });
  });

  test("shutdownActiveRuns interrupts in-flight ChatRun, flushes partial text, and persists interrupted outcome", async () => {
    const events: AuthoringStreamEventRecord[] = [];
    const savedRows = new Map<string, AuthoringChatMessageRecord>();
    const threadId = "thread-sigterm-1";
    const messageId = "msg-sigterm-1";
    const baseRow: AuthoringChatMessageRecord = {
      id: messageId,
      threadId,
      projectId: "proj-1",
      authorSub: "user-1",
      role: "assistant",
      partsJson: [],
      status: "STREAMING",
      createdAt: new Date().toISOString(),
    };
    savedRows.set(messageId, baseRow);

    const gqlClient = {
      appendStreamEvents: async (batch: AuthoringStreamEventRecord[]) => {
        events.push(...batch);
      },
      getStreamEvents: async (_t: string, afterSeq: number, id: string) =>
        events.filter((e) => e.messageId === id && e.seq > afterSeq),
      getThreadMessages: async () => [...savedRows.values()],
      upsertChatMessage: async (row: AuthoringChatMessageRecord) => {
        savedRows.set(row.id, row);
      },
    };

    const run = await ChatRun.claim({
      threadId,
      projectId: "proj-1",
      messageId,
      gqlClient,
      onPersist: async (status, partsJson) => {
        await gqlClient.upsertChatMessage({ ...baseRow, status, partsJson });
      },
    });

    run.append({ type: "text-start", id: "t1" });
    run.append({ type: "text-delta", id: "t1", delta: "Partial card design before rollout..." });

    await shutdownActiveRuns();

    expect(run.signal.aborted).toBe(true);
    const persisted = savedRows.get(messageId)!;
    expect(persisted.status).toBe("ERROR");
    expect(persisted.partsJson).toEqual([
      { type: "text", text: "Partial card design before rollout..." },
      { type: "outcome", outcome: "interrupted" },
    ]);
  });

  test("followRun finalizes an orphaned STREAMING message in DB immediately when no active writer owns it", async () => {
    const events: AuthoringStreamEventRecord[] = [
      {
        threadId: "thread-orphan",
        projectId: "proj-1",
        messageId: "msg-orphan",
        seq: 1,
        createdAt: "",
        chunkJson: { type: "text-start", id: "t1" },
      },
      {
        threadId: "thread-orphan",
        projectId: "proj-1",
        messageId: "msg-orphan",
        seq: 2,
        createdAt: "",
        chunkJson: { type: "text-delta", id: "t1", delta: "Streamed before crash" },
      },
    ];
    const rows = new Map<string, AuthoringChatMessageRecord>([
      [
        "msg-orphan",
        {
          id: "msg-orphan",
          threadId: "thread-orphan",
          projectId: "proj-1",
          authorSub: "user-1",
          role: "assistant",
          partsJson: [],
          status: "STREAMING",
          createdAt: new Date().toISOString(),
        },
      ],
    ]);

    const client = {
      getStreamEvents: async (_t: string, afterSeq: number, id: string) =>
        events.filter((e) => e.messageId === id && e.seq > afterSeq),
      getThreadMessages: async () => [...rows.values()],
      upsertChatMessage: async (row: AuthoringChatMessageRecord) => {
        rows.set(row.id, row);
      },
    };

    const gen = await followRun(client, "thread-orphan", "msg-orphan");
    expect(gen).not.toBeNull();
    const received = [];
    for await (const chunk of gen!) received.push(chunk);

    expect(received.at(-1)).toEqual({ type: "finish" });
    expect(rows.get("msg-orphan")!.status).toBe("ERROR");
    expect(rows.get("msg-orphan")!.partsJson).toEqual([
      { type: "text", text: "Streamed before crash" },
      { type: "outcome", outcome: "interrupted" },
    ]);
  });

  test("restoreAuthoringMessages turns historical blank ERROR assistant rows into interrupted outcome messages", () => {
    const restored = restoreAuthoringMessages([
      { id: "blank-err-1", role: "assistant", status: "ERROR", partsJson: [] },
    ]);
    expect(restored).toHaveLength(1);
    expect(restored[0].metadata).toEqual({ outcome: "interrupted" });
  });
});
