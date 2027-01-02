/** @jest-environment node */
import { Agent, type MastraLanguageModel } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import {restoreAuthoringMessages} from "../../lib/authoring-chat-history";
import {convertToModelMessages, type UIMessageChunk } from "ai";
import { MockLanguageModelV3, convertArrayToReadableStream } from "ai/test";
import { z } from "zod";
import { AuthoringAgentController } from "../../server/authoring/agent-controller";
import { ChatQueue } from "../../server/authoring/chat-queue";
import { ChatRun } from "../../server/authoring/chat-runs";
import type { FollowUp } from "../../lib/authoring-follow-up";

async function collectStream(stream: ReadableStream<UIMessageChunk>): Promise<UIMessageChunk[]> {
  const out: UIMessageChunk[] = [];
  const reader = stream.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) out.push(value);
  }
  return out;
}

describe("AuthoringAgentController (instant mid-generation steering + atomic-tool safety)", () => {
  let serial = 0;

  it("immediately interrupts slow mid-generation text on steer and seamlessly resumes with steering context", async () => {
    const threadId = `ctrl-instant-${serial++}`;
    const messageId = `msg-${serial}`;
    const run = await ChatRun.claim({ threadId, projectId: "p", messageId, gqlClient: null });
    const queue = new ChatQueue(threadId, "designer");
    const delivered: FollowUp[] = [];
    const seenPrompts: unknown[] = [];

    try {
      const model = new MockLanguageModelV3({
        doStream: async ({ prompt, abortSignal }) => {
          seenPrompts.push(prompt);
          const attempt = seenPrompts.length;
          if (attempt === 1) {
            return {
              stream: new ReadableStream({
                async start(controller) {
                  controller.enqueue({ type: "text-start", id: "t1" });
                  controller.enqueue({ type: "text-delta", id: "t1", delta: "Starting draft..." });
                  // Wait for steer abort rather than finishing slow rambling
                  await new Promise<void>((_, reject) => {
                    abortSignal?.addEventListener("abort", () => {
                      const err = new Error("Aborted");
                      err.name = "AbortError";
                      reject(err);
                    });
                  });
                },
              }),
            };
          }
          return {
            stream: convertArrayToReadableStream([
              { type: "text-start" as const, id: "t2" },
              { type: "text-delta" as const, id: "t2", delta: "Steered cleanly!" },
              { type: "text-end" as const, id: "t2" },
              {
                type: "finish" as const,
                finishReason: { unified: "stop" as const, raw: undefined },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 5, text: 5, reasoning: 0 },
                },
              },
            ]),
          };
        },
      });

      const agent = new Agent({
        id: "ctrl-test",
        name: "ctrl-test",
        instructions: "Test",
        model: model as unknown as MastraLanguageModel,
      });

      const controller = new AuthoringAgentController({
        agent,
        queue,
        threadId,
        messageId,
        signal: run.signal,
        deliver: (item) => { delivered.push(item); run.append({type:"data-followUp",data:item}); },
      });

      // Trigger a steer 40ms into the first generation while zero tools are active
      setTimeout(() => {
        void queue.add(messageId, { id: "s1", mode: "steer", text: "Actually make it angular" });
      }, 40);

      const response = controller.stream({
        modelMessages: [{ role: "user", content: "Draw Alley Lookout" }],
        onRetryCompaction: async () => null,
      });
      const [raw, wire] = response.tee();
      const [chunks,status] = await Promise.all([collectStream(raw),run.consume(wire)]);
      expect(status).toBe("COMPLETE");
      expect(chunks.some(x=>x.type==="abort" || x.type==="error")).toBe(false);
      const saved = JSON.stringify(run.savedParts());
      expect(saved).toContain("Starting draft");
      expect(saved).toContain("Actually make it angular");
      expect(saved).toContain("Steered cleanly!");

      expect(seenPrompts).toHaveLength(2);
      expect(delivered.map((d) => d.id)).toEqual(["s1"]);
      expect(JSON.stringify(seenPrompts[1])).toContain("Actually make it angular");
      const text = chunks
        .filter((c): c is Extract<UIMessageChunk, { type: "text-delta" }> => c.type === "text-delta")
        .map((c) => c.delta)
        .join("");
      expect(text).toContain("Steered cleanly!");
    } finally {
      await run.finish();
    }
  });

  it("lets an active atomic tool finish before delivering a steer at the prepareStep boundary", async () => {
    const threadId = `ctrl-atomic-${serial++}`;
    const messageId = `msg-atomic-${serial}`;
    const run = await ChatRun.claim({ threadId, projectId: "p", messageId, gqlClient: null });
    const queue = new ChatQueue(threadId, "designer");
    const delivered: FollowUp[] = [];
    const seenPrompts: unknown[] = [];
    let toolCompleted = false;

    try {
      const model = new MockLanguageModelV3({
        doStream: async ({ prompt }) => {
          seenPrompts.push(prompt);
          const first = seenPrompts.length === 1;
          return {
            stream: convertArrayToReadableStream([
              ...(first
                ? [{ type: "tool-call" as const, toolCallId: "paint-1", toolName: "atomic_paint", input: "{}" }]
                : [
                    { type: "text-start" as const, id: "t-final" },
                    { type: "text-delta" as const, id: "t-final", delta: "Applied after paint" },
                    { type: "text-end" as const, id: "t-final" },
                  ]),
              {
                type: "finish" as const,
                finishReason: { unified: first ? ("tool-calls" as const) : ("stop" as const), raw: undefined },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 4, text: 4, reasoning: 0 },
                },
              },
            ]),
          };
        },
      });

      const atomicPaint = createTool({
        id: "atomic_paint",
        description: "Atomic paint step",
        inputSchema: z.object({}),
        execute: async () => {
          await queue.add(messageId, { id: "s-mid-tool", mode: "steer", text: "Add cyan gem next" });
          await new Promise((r) => setTimeout(r, 30));
          toolCompleted = true;
          return "painted";
        },
      });

      const agent = new Agent({
        id: "ctrl-atomic",
        name: "ctrl-atomic",
        instructions: "Test",
        model: model as unknown as MastraLanguageModel,
        tools: { atomic_paint: atomicPaint },
      });

      const controller = new AuthoringAgentController({
        agent,
        queue,
        threadId,
        messageId,
        signal: run.signal,
        deliver: (item) => delivered.push(item),
      });

      const chunks = await collectStream(
        controller.stream({
          modelMessages: [{ role: "user", content: "Paint shield" }],
        })
      );

      expect(toolCompleted).toBe(true);
      expect(seenPrompts).toHaveLength(2);
      expect(delivered.map((d) => d.id)).toEqual(["s-mid-tool"]);
      expect(JSON.stringify(seenPrompts[1])).toContain("Add cyan gem next");
      const text = chunks
        .filter((c): c is Extract<UIMessageChunk, { type: "text-delta" }> => c.type === "text-delta")
        .map((c) => c.delta)
        .join("");
      expect(text).toContain("Applied after paint");
    } finally {
      await run.finish();
    }
  });
});

describe("malformed tool generation through Mastra", () => {
  async function scenario(mode: "stall" | "length" | "again" | "bad-json" | "bad-schema") {
    const writes: string[] = [];
    const aborts: string[] = [];
    let recoveryPrompt = "";
    let generations = 0;
    const model = new MockLanguageModelV3({
      doStream: async ({ abortSignal, prompt }) => {
        const attempt = ++generations;
        if (attempt === 3) recoveryPrompt = JSON.stringify(prompt);
        const id = "call-" + attempt;
        const toolName = "write";
        if ((attempt === 2 && mode === "stall") || (attempt >= 2 && mode === "again")) {
          return {
            stream: new ReadableStream({
              start(c) {
                c.enqueue({ type: "tool-input-start", id, toolName });
                c.enqueue({ type: "tool-input-delta", id, delta: '{"key":' });
                for (let n = 0; n < 16; n++)
                  c.enqueue({ type: "tool-input-delta", id, delta: " \n".repeat(80) });
                abortSignal?.addEventListener(
                  "abort",
                  () => {
                    aborts.push(id);
                    c.close();
                  },
                  { once: true }
                );
              },
            }),
          };
        }
        if (attempt === 2 && mode === "length") {
          return {
            stream: convertArrayToReadableStream([
              { type: "tool-input-start" as const, id, toolName },
              { type: "tool-input-delta" as const, id, delta: '{"key":' },
              {
                type: "finish" as const,
                finishReason: { unified: "length" as const, raw: undefined },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 5, text: 5, reasoning: 0 },
                },
              },
            ]),
          };
        }
        const input =
          attempt === 1
            ? '{"key":"first"}'
            : attempt === 2
              ? mode === "bad-json"
                ? '{"key":'
                : '{"key":4}'
              : '{"key":"second"}';
        const done = attempt >= 4;
        return {
          stream: convertArrayToReadableStream([
            ...(done
              ? [
                  { type: "text-start" as const, id },
                  { type: "text-delta" as const, id, delta: "Finished" },
                  { type: "text-end" as const, id },
                ]
              : [{ type: "tool-call" as const, toolCallId: id, toolName, input }]),
            {
              type: "finish" as const,
              finishReason: { unified: done ? ("stop" as const) : ("tool-calls" as const), raw: undefined },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 5, text: 5, reasoning: 0 },
              },
            },
          ]),
        };
      },
    });
    const tool = createTool({
      id: "write",
      description: "save",
      inputSchema: z.object({ key: z.string() }),
      execute: async ({ key }) => {
        writes.push(key);
        return { saved: key };
      },
    });
    const agent = new Agent({
      id: "guard",
      name: "guard",
      instructions: "test",
      model: model as unknown as MastraLanguageModel,
      tools: { write: tool },
    });
    const threadId = "guard-" + mode;
    const run = await ChatRun.claim({ threadId, messageId: threadId, projectId: "p", gqlClient: null });
    const retry = jest.fn(async () => {
      await run.flush();
      const restored = restoreAuthoringMessages([
        { id: threadId, role: "assistant", status: "STREAMING", partsJson: run.savedParts() },
      ]);
      return [
        { role: "user", content: "save both" },
        ...(await convertToModelMessages(restored)),
        { role: "system", content: "Correct just that call" },
      ];
    });
    const controller = new AuthoringAgentController({
      agent,
      queue: new ChatQueue(threadId, "tester"),
      threadId,
      messageId: threadId,
      signal: run.signal,
      deliver: () => {},
      maxSteps: 6,
    });
    const timeout = setTimeout(() => run.stop(), 4000);
    try {
      const stream = controller.stream({
        modelMessages: [{ role: "user", content: "save both" }],
        onMalformedInput: retry,
      });
      const status = await run.consume(stream);
      return {
        status,
        writes,
        aborts,
        recoveryPrompt,
        retries: retry.mock.calls.length,
        parts: run.savedParts().map((p) => p.type),
      };
    } finally {
      clearTimeout(timeout);
      await run.finish();
    }
  }

  it.each(["stall", "length", "bad-json", "bad-schema"] as const)(
    "corrects %s without repeating the first write",
    async (mode) => {
      const result = await scenario(mode);
      expect(result).toMatchObject({
        status: "COMPLETE",
        writes: ["first", "second"],
        retries: mode === "stall" || mode === "length" ? 1 : 0,
      });
      expect(result.recoveryPrompt).toContain("saved");
      if (mode === "stall") {
        expect(result.aborts).toEqual(["call-2"]);
        expect(result.recoveryPrompt).toContain("Correct just that call");
      }
    },
    10000
  );

  it("stops after one failed regeneration", async () => {
    expect(await scenario("again")).toMatchObject({ status: "ERROR", writes: ["first"], retries: 1 });
  }, 10000);

  it("retries with compacted messages when the upstream stream emits a context_length_exceeded error chunk", async () => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        calls += 1;
        if (calls === 1) {
          return {
            stream: convertArrayToReadableStream([
              {
                type: "error" as const,
                error: new Error(
                  "Your input exceeds the context window of this model. Please adjust your input and try again."
                ),
              },
            ]),
          };
        }
        return {
          stream: convertArrayToReadableStream([
            { type: "text-start" as const, id: "t-1" },
            { type: "text-delta" as const, id: "t-1", delta: "Compacted and resumed cleanly." },
            { type: "text-end" as const, id: "t-1" },
            {
              type: "finish" as const,
              finishReason: { unified: "stop" as const, raw: undefined },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 5, text: 5, reasoning: 0 },
              },
            },
          ]),
        };
      },
    });
    const agent = new Agent({
      id: "compact-retry",
      name: "compact-retry",
      instructions: "test",
      model: model as unknown as MastraLanguageModel,
    });
    const threadId = "compact-retry-stream-err";
    const run = await ChatRun.claim({ threadId, messageId: threadId, projectId: "p", gqlClient: null });
    const onRetryCompaction = jest.fn(async (err: unknown) => {
      if (!String(err).includes("exceeds the context window")) return null;
      return [{ role: "user", content: "compacted prompt" }];
    });
    const controller = new AuthoringAgentController({
      agent,
      queue: new ChatQueue(threadId, "tester"),
      threadId,
      messageId: threadId,
      signal: run.signal,
      deliver: () => {},
      maxSteps: 4,
    });
    try {
      const stream = controller.stream({
        modelMessages: [{ role: "user", content: "giant uncompacted history" }],
        onRetryCompaction,
      });
      const status = await run.consume(stream);
      expect(status).toBe("COMPLETE");
      expect(onRetryCompaction).toHaveBeenCalledTimes(1);
      expect(calls).toBe(2);
      expect(
        run.savedParts().some((p) => p.type === "text" && String(p.text).includes("Compacted and resumed cleanly."))
      ).toBe(true);
    } finally {
      await run.finish();
    }
  }, 10000);
});
