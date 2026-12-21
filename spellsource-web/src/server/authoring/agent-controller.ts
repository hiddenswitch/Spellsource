import { toAISdkStream } from "@mastra/ai-sdk";
import type { Agent } from "@mastra/core/agent";
import type { RequestContext } from "@mastra/core/request-context";
import type { UIMessageChunk } from "ai";
import type { FollowUp } from "../../lib/authoring-follow-up";
import {
  ChatQueue,
  steeringStep,
  subscribeThreadSteers,
} from "./chat-queue";

type StreamUsage = {
  inputTokens?: number;
  outputTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number };
  cachedInputTokens?: number;
};

export interface AuthoringAgentControllerOptions {
  agent: Agent;
  queue: ChatQueue;
  threadId: string;
  messageId: string;
  signal: AbortSignal;
  deliver: (item: FollowUp) => void;
  maxSteps?: number;
}

export interface AuthoringControllerStreamParams {
  modelMessages: unknown[];
  requestContext?: RequestContext;
  tracingOptions?: { metadata?: Record<string, unknown> };
  providerOptions?: Record<string, unknown>;
  messageMetadata?: (args: { part: { type: string; totalUsage?: StreamUsage } }) => Record<string, unknown> | undefined;
  onRetryCompaction?: (err: unknown) => Promise<unknown[] | null>;
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  const message = String((err as { message?: unknown }).message ?? "");
  return name === "AbortError" || /abort/i.test(message);
}

/**
 * Multi-pod Redis-aware AgentController over Mastra's Agent runtime.
 *
 * Combines Mastra AgentController's instant mid-generation steering with atomic
 * tool safety:
 * - While the model is streaming reasoning/text with zero in-flight tools, a
 *   real-time steer notification (local EventEmitter or Redis pub/sub across pods)
 *   aborts only the current LLM step, injects the steering message into context,
 *   and seamlessly continues in the same ReadableStream.
 * - While a tool call (e.g. Besprited paint/Lua or ComfyUI) is actively executing,
 *   the tool finishes atomically and Mastra's `prepareStep` injects the steer
 *   immediately at the tool boundary.
 * - Queued follow-ups (`mode: "queue"`) remain untouched for `queue.nextTurn()`.
 */
export class AuthoringAgentController {
  private readonly maxSteps: number;

  constructor(private readonly options: AuthoringAgentControllerOptions) {
    this.maxSteps = options.maxSteps ?? 32;
  }

  stream(params: AuthoringControllerStreamParams): ReadableStream<UIMessageChunk> {
    const { agent, queue, threadId, messageId, signal, deliver } = this.options;
    const maxSteps = this.maxSteps;
    const maxSteerRestarts = 8;

    return new ReadableStream<UIMessageChunk>({
      async start(controller) {
        let currentMessages = [...params.modelMessages];
        let remainingSteps = maxSteps;
        let steerRestarts = 0;
        let compactedOnce = false;

        let activeStepAbort: AbortController | null = null;
        let interruptForSteer = false;
        const activeToolCalls = new Set<string>();

        const onOuterAbort = () => {
          activeStepAbort?.abort();
        };
        if (signal.aborted) {
          controller.close();
          return;
        }
        signal.addEventListener("abort", onOuterAbort, { once: true });

        const unsubscribeSteer = subscribeThreadSteers(threadId, () => {
          if (signal.aborted || !activeStepAbort || interruptForSteer) return;
          // Only abort mid-step when no atomic tool call is actively executing;
          // if a tool is executing, Mastra's prepareStep delivers the steer right after it returns.
          if (activeToolCalls.size === 0 && steerRestarts < maxSteerRestarts) {
            interruptForSteer = true;
            activeStepAbort.abort();
          }
        });

        try {
          while (!signal.aborted && remainingSteps > 0) {
            interruptForSteer = false;
            activeToolCalls.clear();
            const stepAbort = new AbortController();
            activeStepAbort = stepAbort;

            let partialText = "";
            let stepsExecuted = 0;
            let deferredFinish: UIMessageChunk | null = null;

            let mastraStream;
            try {
              mastraStream = await agent.stream(
                currentMessages as unknown as Parameters<Agent["stream"]>[0],
                {
                  ...(params.requestContext ? { requestContext: params.requestContext } : {}),
                  ...(params.tracingOptions ? { tracingOptions: params.tracingOptions } : {}),
                  prepareStep: steeringStep(queue, messageId, stepAbort.signal, deliver),
                  maxSteps: remainingSteps,
                  abortSignal: stepAbort.signal,
                  ...(params.providerOptions ? { providerOptions: params.providerOptions as never } : {}),
                }
              );
            } catch (streamErr) {
              if (!compactedOnce && params.onRetryCompaction) {
                const nextMessages = await params.onRetryCompaction(streamErr);
                if (nextMessages) {
                  compactedOnce = true;
                  currentMessages = nextMessages;
                  continue;
                }
              }
              throw streamErr;
            }

            const uiStream = toAISdkStream(mastraStream, {
              from: "agent",
              version: "v7",
              sendReasoning: true,
              ...(params.messageMetadata
                ? { messageMetadata: params.messageMetadata as never }
                : {}),
            }) as unknown as ReadableStream<UIMessageChunk>;

            const reader = uiStream.getReader();
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;

                if (value.type === "text-delta" && typeof value.delta === "string") {
                  partialText += value.delta;
                } else if (
                  (value.type === "tool-input-start" || value.type === "tool-input-available") &&
                  "toolCallId" in value &&
                  typeof value.toolCallId === "string"
                ) {
                  activeToolCalls.add(value.toolCallId);
                } else if (
                  (value.type === "tool-output-available" ||
                    value.type === "tool-output-error" ||
                    value.type === "tool-input-error") &&
                  "toolCallId" in value &&
                  typeof value.toolCallId === "string"
                ) {
                  activeToolCalls.delete(value.toolCallId);
                } else if (value.type === "finish-step") {
                  stepsExecuted += 1;
                } else if (value.type === "finish") {
                  deferredFinish = value;
                  continue;
                } else if (value.type === "start" && steerRestarts > 0) {
                  continue;
                }

                controller.enqueue(value);
              }
            } catch (readErr) {
              if (!(interruptForSteer && !signal.aborted && isAbortLikeError(readErr))) {
                throw readErr;
              }
            } finally {
              reader.releaseLock();
            }

            activeStepAbort = null;
            remainingSteps = Math.max(1, remainingSteps - Math.max(1, stepsExecuted));

            if (interruptForSteer && !signal.aborted) {
              const steers = await queue.takeSteers(messageId);
              if (steers.length > 0) {
                steerRestarts += 1;
                if (partialText.trim()) {
                  currentMessages = [
                    ...currentMessages,
                    { role: "assistant", content: [{ type: "text", text: partialText }] },
                  ];
                }
                for (const item of steers) {
                  deliver(item);
                  currentMessages = [
                    ...currentMessages,
                    { role: "user", content: [{ type: "text", text: item.text }] },
                  ];
                }
                continue;
              }
            }

            if (deferredFinish) {
              controller.enqueue(deferredFinish);
            }
            break;
          }
          controller.close();
        } catch (err) {
          if (signal.aborted) {
            controller.close();
          } else {
            controller.error(err);
          }
        } finally {
          activeStepAbort = null;
          unsubscribeSteer();
          signal.removeEventListener("abort", onOuterAbort);
        }
      },
    });
  }
}
