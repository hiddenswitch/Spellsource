/** @jest-environment node */
import { Agent, type MastraLanguageModel } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import type { UIMessageChunk } from "ai";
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
        deliver: (item) => delivered.push(item),
      });

      // Trigger a steer 40ms into the first generation while zero tools are active
      setTimeout(() => {
        void queue.add(messageId, { id: "s1", mode: "steer", text: "Actually make it angular" });
      }, 40);

      const chunks = await collectStream(
        controller.stream({
          modelMessages: [{ role: "user", content: "Draw Alley Lookout" }],
        })
      );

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
