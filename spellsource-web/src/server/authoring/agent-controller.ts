import {ToolInputProgress} from "./model-output-recovery";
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
  initiatorSub?: string;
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
  /** Called after each individual LLM step with that step's single-call token usage (not cumulative across steps). */
  onStepUsage?: (usage: StreamUsage) => void;
  /** Rebuild from the in-flight response so completed tool work survives a text interruption. */
  onSteered?: () => Promise<unknown[]>;
  onMalformedInput?: (error: Error) => Promise<unknown[]>;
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
    const { agent, queue, threadId, messageId, initiatorSub, signal, deliver } = this.options;
    const maxSteps = this.maxSteps;
    const maxSteerRestarts = 8;

    return new ReadableStream<UIMessageChunk>({
      async start(controller) {
        let currentMessages = [...params.modelMessages];
        let remainingSteps = maxSteps;
        let steerRestarts = 0;
        let compactedOnce = false;
        let correctedInput = false;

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
                  prepareStep: steeringStep(queue, messageId, stepAbort.signal, deliver, { initiatorSub }),
                  maxSteps: remainingSteps,
                  abortSignal: stepAbort.signal,
                  ...(params.onStepUsage
                    ? {
                        onStepFinish: (step: { usage?: StreamUsage }) => {
                          if (step?.usage) params.onStepUsage?.(step.usage);
                        },
                      }
                    : {}),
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
            const progress = new ToolInputProgress();
            const drafting = new Map<string, string>();
            let failed = false;
            let malformed: Error | undefined;
            let retryCompactionErr: unknown;
            let retryFromReadThrow = false;
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;

                // Aborting a model step to steer is internal. ChatRun treats an
                // abort chunk as the end of the entire response.
                if (interruptForSteer && !signal.aborted &&
                    (value.type === "abort" || value.type === "error" || value.type === "finish")) break;

                if (value.type === "error") {
                  if (!compactedOnce && params.onRetryCompaction && !partialText && stepsExecuted === 0) {
                    const errorText =
                      "errorText" in value && typeof value.errorText === "string"
                        ? value.errorText
                        : JSON.stringify(value);
                    retryCompactionErr = new Error(errorText);
                    stepAbort.abort();
                    void reader.cancel().catch(() => undefined);
                    break;
                  }
                  failed = true;
                } else if (value.type === "abort") {
                  failed = true;
                }
                if (value.type === "tool-input-start") drafting.set(value.toolCallId, value.toolName);
                if (value.type === "tool-input-available" || value.type === "tool-input-error" ||
                    value.type === "tool-output-available" || value.type === "tool-output-error")
                  drafting.delete(value.toolCallId);
                const stalled = value.type === "tool-input-delta" && drafting.has(value.toolCallId) &&
                  progress.stalled(value.toolCallId, value.inputTextDelta);
                const truncated = value.type === "finish" && value.finishReason === "length" && drafting.size > 0;
                if (!failed && (stalled || truncated)) {
                  const toolCallId = stalled ? value.toolCallId : drafting.keys().next().value!;
                  const toolName = drafting.get(toolCallId)!;
                  malformed = new Error("Incomplete tool arguments for " + toolName + (stalled ? " (stalled)" : " (length)"));
                  stepAbort.abort();
                  void reader.cancel().catch(() => undefined);
                  // No input was dispatched. Keep the failed attempt visible and
                  // leave all completed tool results in the conversation.
                  controller.enqueue({
                    type: "tool-input-error", toolName, toolCallId, input: {},
                    errorText: "The assistant could not finish preparing this action.",
                  });
                  if (activeToolCalls.size !== 1) throw malformed;
                  break;
                }

                if (value.type === "text-delta" && typeof value.delta === "string") {
                  partialText += value.delta;
                } else if (
                  (value.type === "tool-input-start" || value.type === "tool-input-available") &&
                  "toolCallId" in value &&
                  typeof value.toolCallId === "string"
                ) {
                  activeToolCalls.add(value.toolCallId);
                } else if (
                  ((value.type === "tool-output-available" && !value.preliminary) ||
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
                } else if (value.type === "start" && (steerRestarts > 0 || correctedInput || compactedOnce)) {
                  continue;
                }

                controller.enqueue(value);
              }
            } catch (readErr) {
              if (interruptForSteer && !signal.aborted && isAbortLikeError(readErr)) {
                // Other providers throw instead of emitting an abort chunk.
              } else if (!compactedOnce && params.onRetryCompaction && !partialText && stepsExecuted === 0) {
                retryCompactionErr = readErr;
                retryFromReadThrow = true;
              } else {
                throw readErr;
              }
            } finally {
              reader.releaseLock();
            }

            activeStepAbort = null;

            if (retryCompactionErr && !signal.aborted && !compactedOnce && params.onRetryCompaction) {
              const nextMessages = await params.onRetryCompaction(retryCompactionErr);
              if (nextMessages) {
                compactedOnce = true;
                currentMessages = nextMessages;
                continue;
              }
              if (retryFromReadThrow) throw retryCompactionErr;
              const errMsg =
                retryCompactionErr instanceof Error
                  ? retryCompactionErr.message
                  : String(retryCompactionErr);
              controller.enqueue({ type: "error", errorText: errMsg });
              break;
            }

            remainingSteps -= Math.max(1, stepsExecuted + (malformed ? 1 : 0));

            if (malformed && !signal.aborted) {
              if (correctedInput || !params.onMalformedInput || remainingSteps <= 0) throw malformed;
              correctedInput = true;
              currentMessages = await params.onMalformedInput(malformed);
              continue;
            }

            if (interruptForSteer && !signal.aborted) {
              const steers = await queue.takeSteers(messageId);
              if (steers.length > 0 || params.onSteered) {
                steerRestarts += 1;
                // Give the last allowed interruption one step to respond.
                remainingSteps = Math.max(1,remainingSteps);
                if (params.onSteered) {
                  for (const item of steers) deliver(item);
                  currentMessages = await params.onSteered();
                  continue;
                }
                if (partialText.trim()) {
                  currentMessages = [
                    ...currentMessages,
                    { role: "assistant", content: [{ type: "text", text: partialText }] },
                  ];
                }
                for (const item of steers) {
                  deliver(item);
                  const isCollaboratorSteer =
                    Boolean(initiatorSub) &&
                    Boolean(item.authorSub) &&
                    item.authorSub !== initiatorSub;
                  const formattedText = isCollaboratorSteer
                    ? `[Steer from ${item.authorDisplayName?.trim() || item.authorSub}]: ${item.text}`
                    : item.text;
                  currentMessages = [
                    ...currentMessages,
                    { role: "user", content: [{ type: "text", text: formattedText }] },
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
