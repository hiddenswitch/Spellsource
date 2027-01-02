import { nameNewConversation } from "./chat-title";
import {
  broadcastConversationChange,
  broadcastProjectRefresh,
  normalizeThreadSummary,
} from "./workspace-events";
import { expandFollowUps, isFollowUp, userMessage, type FollowUp } from "../../lib/authoring-follow-up";
import { restoreAuthoringMessages } from "../../lib/authoring-chat-history";
import {
  injectCompactedObservationsPrefix,
  isContextLengthOverflowError,
  prepareCachePreservingThreadWindow,
  resolveCompactionMaxActiveTokens,
  stripLeakedBinaryToolOutputs,
} from "./thread-compaction";
import { AuthoringAgentController } from "./agent-controller";
import { ChatQueue } from "./chat-queue";
import { getAuthoringSharingService } from "./sharing-service";
import { artworkConsentForTurn } from "./artwork-consent";
import { readWorkshopArtifact, readWorkshopArtifactInputSchema } from "./workshop-artifact-tools";
import { prepareChatAttachments, referenceHistoricalImages } from "./chat-attachments";
import { UserFilesError } from "./user-files";
import { recordOpenAiQuotaError } from "./openai-credit-metrics";
import {
  context as otelContext,
  SpanKind,
  SpanStatusCode,
  trace as otelTrace,
} from "@opentelemetry/api";
import type { MastraLanguageModel, ToolsInput } from "@mastra/core/agent";
import { convertToModelMessages, type UIMessage, type UIMessageChunk } from "ai";
import { randomUUID } from "crypto";
import { AuthoringGraphQLDataClient, type AuthoringChatMessageRecord } from "./graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "./k8s-sandbox-client";
import { authoringMessageId } from "./message-id";
import {
  buildPromptCacheProviderOptions,
  extractCacheReadTokens,
  getAuthoringModelRegistry,
} from "./model-registry";
import { getAuthoringQuotaManager } from "./quotas";
import type { ResolvedAuthoringAuth } from "./request-auth";
import { ChatRun } from "./chat-runs";
import { createProjectHeadStateLoader } from "./project-head-state";
import {
  ENDUSER_ID_ATTR,
  getSpellsourceTracer,
  recordFailure,
  withBaggageEntries,
} from "../telemetry/tracing";
import { buildDeterministicProjectSummary, createAuthoringAgentTools } from "./tools";
import {
  buildAuthoringRequestContext,
  getSpellsourceMastra,
  SPELLSOURCE_AUTHORING_AGENT_KEY,
} from "../mastra";

export class AuthoringChatLaunchError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly resourceKind?: string
  ) {
    super(message);
    this.name = "AuthoringChatLaunchError";
  }
}

export interface LaunchAuthoringChatParams {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  threadId?: string | null;
  dimetricView?: boolean;
  retryOf?: string;
  messages: UIMessage[];
}

export interface LaunchedAuthoringChatRun {
  threadId: string;
  messageId: string;
  promptCacheKey: string;
  response: ChatRun;
}

export async function launchAuthoringChatTurn(
  params: LaunchAuthoringChatParams
): Promise<LaunchedAuthoringChatRun> {
  if (params.auth.isGuest) {
    throw new AuthoringChatLaunchError(403, "Guest viewers cannot send messages.");
  }
  const { userSub, accessToken } = params.auth;
  const projectId = params.projectId.trim();
  if (!projectId) {
    throw new AuthoringChatLaunchError(400, "projectId is required");
  }
  const uiMessages = Array.isArray(params.messages) ? params.messages : [];
  if (uiMessages.length === 0) {
    throw new AuthoringChatLaunchError(400, "messages array must not be empty");
  }

  const quotaManager = getAuthoringQuotaManager();
  const lease = await quotaManager.acquireLease(userSub, "LLM_STREAM", 1, true);

  const gqlClient = new AuthoringGraphQLDataClient({
    userSub,
    accessToken,
    email: params.auth.email,
  });

  let run: ChatRun | undefined;
  let assistantRow: AuthoringChatMessageRecord | undefined;
  try {
    const project = await gqlClient.getProject(projectId);
    if (!project) {
      await lease.release();
      throw new AuthoringChatLaunchError(404, `Project ${projectId} not found or access denied by RLS`);
    }

    const requestedThread =
      params.threadId && params.threadId !== `thread-${projectId}` ? params.threadId : undefined;
    const thread = await gqlClient.ensureChatThread(
      projectId,
      requestedThread ?? project.chatThread?.id ?? projectId
    );
    const assistantMessageId = randomUUID();
    run = await ChatRun.claim({ threadId: thread.id, projectId, messageId: assistantMessageId, gqlClient });
    const response = run;
    const headState = createProjectHeadStateLoader({
      gqlClient,
      projectId,
      initialGenerationContext: thread.generationContextJson,
      fallbackProject: project,
      monotonicSeriesIndex: true,
    });

    // Claim the thread before validating its tail. A second retry or a new
    // turn from a collaborator must not overwrite or resend the old message.
    let historyForTurn = uiMessages;
    let interrupted: UIMessage[] = [];
    if (params.retryOf) {
      const rows = await gqlClient.getThreadMessages(thread.id);
      const failed = rows.at(-1);
      const request = rows.at(-2);
      if (!failed || failed.role !== "assistant" || failed.status !== "ERROR" ||
          failed.id !== params.retryOf || failed.authorSub !== userSub ||
          !request || request.role !== "user" || request.authorSub !== userSub ||
          request.id !== uiMessages.at(-1)?.id) {
        throw new AuthoringChatLaunchError(409, "This conversation has moved on. Refresh to continue.");
      }
      historyForTurn = restoreAuthoringMessages(rows.slice(0,-1));
      interrupted = restoreAuthoringMessages([failed]);
    } else if (uiMessages.length === 1 && uiMessages[0].role === "user" &&
        (uiMessages[0].metadata as {loadHistory?:boolean} | undefined)?.loadHistory === true) {
      const incoming = uiMessages[0];
      const id = authoringMessageId(thread.id, incoming.id);
      const rows = await gqlClient.getThreadMessages(thread.id);
      historyForTurn = [...restoreAuthoringMessages(rows.filter(row => row.id !== id)), incoming];
    }
    const attachments = await prepareChatAttachments(expandFollowUps(historyForTurn, userSub), userSub, accessToken, async (ref) => {
      const parsed = readWorkshopArtifactInputSchema.safeParse(ref);
      if (!parsed.success) throw new UserFilesError(400, "Invalid chat reference.");
      return readWorkshopArtifact(gqlClient, userSub, parsed.data);
    });
    const lastUserMessage = attachments.saved.at(-1);
    let savedUserMessageId: string | undefined;
    if (params.retryOf) {
      // Keep completed tools visible to the model so it can continue from
      // their results. Keep the original user row, timestamp and attachments.
      for (const message of expandFollowUps(interrupted, userSub)) {
        const parts = message.parts.filter(part => part.type === "dynamic-tool" || message.role === "user");
        if (parts.length) attachments.model.push({...message, parts});
      }
    } else if (lastUserMessage && lastUserMessage.role === "user") {
      savedUserMessageId = authoringMessageId(thread.id, lastUserMessage.id);
      await gqlClient.upsertChatMessage({
        id: savedUserMessageId,
        threadId: thread.id,
        projectId,
        authorSub: userSub,
        role: "user",
        partsJson: (lastUserMessage.parts as unknown[]) ?? [],
        status: "COMPLETE",
        createdAt: new Date().toISOString(),
      });
    }

    assistantRow = {
      id: assistantMessageId,
      threadId: thread.id,
      projectId,
      authorSub: userSub,
      role: "assistant",
      partsJson: [],
      status: "STREAMING",
      createdAt: new Date().toISOString(),
    };
    await gqlClient.upsertChatMessage(assistantRow);
    const namingConversation =
      lastUserMessage && lastUserMessage.role === "user" && savedUserMessageId
        ? nameNewConversation(gqlClient, thread, savedUserMessageId, lastUserMessage, userSub)
            .then(async () => {
              const refreshedThread = await gqlClient.getChatThread(thread.id).catch(() => null);
              if (refreshedThread) {
                await broadcastConversationChange({
                  actorSub: userSub,
                  type: "UPSERTED",
                  thread: normalizeThreadSummary(refreshedThread, project.title),
                });
              }
            })
            .catch((error) => console.warn("Could not name the conversation:", error))
        : Promise.resolve();

    const registry = getAuthoringModelRegistry();
    const { choice, model } = registry.resolveModel();
    const sandboxClient = new KubernetesAuthoringSandboxClient({ userSub, projectId });

    let producedRevisionId: string | null = null;
    const currentAssistantRow = assistantRow;
    response.setPersistHandler(async (status, partsJson) => {
      await gqlClient.upsertChatMessage({
        ...currentAssistantRow,
        partsJson,
        status,
        producedRevisionId,
        modelId: choice.modelId,
      });
    });

    const consentFor = (message: UIMessage | undefined) =>
      artworkConsentForTurn(
        message,
        async () => {
          if (message !== lastUserMessage) return undefined;
          const history = await gqlClient.getThreadMessages(thread.id);
          const current = history.findIndex((m) => m.id === authoringMessageId(thread.id, lastUserMessage!.id));
          const prior = current > 0 ? history[current - 1] : undefined;
          return prior?.role === "assistant" && prior.status === "COMPLETE" ? prior : undefined;
        }
      );
    let authorizeArtwork = consentFor(lastUserMessage);
    let taintedByCollaboratorSteer = interrupted.some(message =>
      message.parts.some(part => part.type === "data-followUp" && isFollowUp(part.data) &&
        !!part.data.authorSub && part.data.authorSub !== userSub));
    const queue = new ChatQueue(thread.id, userSub);
    const deliver = (item: FollowUp) => {
      if (item.authorSub && item.authorSub !== userSub) {
        taintedByCollaboratorSteer = true;
      }
      authorizeArtwork = consentFor(userMessage(item));
      response.append({ type: "data-followUp", data: item });
    };
    const tools = createAuthoringAgentTools({
      assistantMessageId,
      isCrossUserSteered: () => taintedByCollaboratorSteer,
      authorizeArtwork: (change, destinations) => authorizeArtwork(change, destinations),
      accessToken,
      dimetricView: params.dimetricView === true,
      attachedImageReference: attachments.attachedImageReference,
      userSub,
      projectId,
      threadId: thread.id,
      gqlClient,
      sandboxClient,
      quotaManager,
      getHeadState: headState.getHeadState,
      onGenerationContextUpdated: headState.onGenerationContextUpdated,
      onToolProgress: (toolCallId, progress) => response.mark(toolCallId, { progress }),
      onRevisionProduced: (revId) => {
        producedRevisionId = revId;
        void broadcastProjectRefresh({
          gqlClient,
          projectId,
          type: "REVISION_UPDATED",
          threadId: thread.id,
          actorSub: userSub,
        }).catch(() => undefined);
      },
    });

    const providerOptions = buildPromptCacheProviderOptions("spellsource-authoring", project.id);
    const promptCacheKey = providerOptions.openai.promptCacheKey;

    const { mastra } = await getSpellsourceMastra();
    const authoringAgent = mastra.getAgent(SPELLSOURCE_AUTHORING_AGENT_KEY);
    const requestContext = buildAuthoringRequestContext({
      userSub,
      projectId,
      threadId: thread.id,
      model: model as unknown as MastraLanguageModel,
      tools: tools as unknown as ToolsInput,
    });

    const incomingSpanCtx = otelTrace.getSpanContext(otelContext.active());
    const turnAttributes = {
      [ENDUSER_ID_ATTR]: userSub,
      "spellsource.project_id": projectId,
      "spellsource.thread_id": thread.id,
      "spellsource.message_id": assistantMessageId,
      "gen_ai.request.model": choice.modelId,
    };
    const baseTurnCtx = withBaggageEntries(otelContext.active(), {
      [ENDUSER_ID_ATTR]: userSub,
      "spellsource.project_id": projectId,
      "spellsource.thread_id": thread.id,
      "spellsource.message_id": assistantMessageId,
    });
    const turnSpan = getSpellsourceTracer().startSpan(
      "workshop.chat.turn",
      {
        kind: SpanKind.SERVER,
        attributes: turnAttributes,
        links: incomingSpanCtx ? [{ context: incomingSpanCtx }] : [],
      },
      baseTurnCtx
    );
    const turnContext = otelTrace.setSpan(baseTurnCtx, turnSpan);
    let turnLoopLaunched = false;

    let usage: { inputTokens?: number; outputTokens?: number } | undefined;
    let lastStepContextTokens = 0;
    const continuedHistory = () => {
      const history = restoreAuthoringMessages([{ ...currentAssistantRow, partsJson: response.savedParts() }]);
      const previous = expandFollowUps(history, userSub).map((message) => ({
        ...message,
        parts: message.parts.filter((part) => part.type !== "reasoning"),
      }));
      return [...attachments.model, ...previous];
    };
    const persistCompaction = async (nextGenCtx: ReturnType<typeof headState.getGenerationContext>) => {
      await headState.onGenerationContextUpdated(nextGenCtx);
      await gqlClient
        .updateChatThread({
          threadId: thread.id,
          generationContextJson: nextGenCtx,
          touchUpdatedAt: false,
        })
        .catch(() => undefined);
    };

    const startTurn = async (input: UIMessage[], forceCompact = false): Promise<ReadableStream<UIMessageChunk>> => {
      usage = undefined;
      lastStepContextTokens = 0;

      const buildWindowedMessages = async (compact: boolean) => {
        const windowed = await prepareCachePreservingThreadWindow({
          messages: input,
          threadId: thread.id,
          userSub,
          generationContext: headState.getGenerationContext(),
          model: model as unknown as Parameters<typeof prepareCachePreservingThreadWindow>[0]["model"],
          forceCompact: compact,
          skipAutoCompact: !compact,
          onCheckpointPersisted: persistCompaction,
          abortSignal: response.signal,
        });

        if (windowed.compactedThisTurn) {
          turnSpan.setAttribute("spellsource.compaction.triggered", true);
          turnSpan.setAttribute("spellsource.compaction.compacted_messages", windowed.compactedMessageCount);
          turnSpan.setAttribute("spellsource.compaction.count", windowed.checkpoint?.compactionCount ?? 1);
          if (windowed.summarizerUsage) {
            await quotaManager
              .recordUsage(gqlClient, {
                userSub,
                projectId,
                kind: "LLM_TURN",
                modelOrQueue: choice.modelId,
                promptTokens: windowed.summarizerUsage.inputTokens ?? 0,
                completionTokens: windowed.summarizerUsage.outputTokens ?? 0,
                cachedTokens: extractCacheReadTokens(windowed.summarizerUsage),
              })
              .catch(() => undefined);
          }
        }
        turnSpan.setAttribute("spellsource.compaction.active_tokens_est", windowed.estimatedActiveTokens);

        const converted = stripLeakedBinaryToolOutputs(
          await referenceHistoricalImages(await convertToModelMessages(windowed.activeMessages, { tools }), userSub, accessToken)
        );
        const nextMessages = injectCompactedObservationsPrefix(converted, windowed.observations);
        const latestProjectSummary = buildDeterministicProjectSummary(project, headState.getGenerationContext());
        const user = nextMessages.findLast((msg) => msg.role === "user");
        if (user) {
          const suffix = `\n\n[Active Project Summary]\n${latestProjectSummary}`;
          if (typeof user.content === "string") user.content += suffix;
          else user.content = [...user.content, { type: "text", text: suffix }];
        }
        return nextMessages;
      };

      const modelMessages = await buildWindowedMessages(forceCompact);
      const controller = new AuthoringAgentController({
        agent: authoringAgent,
        queue,
        threadId: thread.id,
        messageId: assistantMessageId,
        initiatorSub: userSub,
        signal: response.signal,
        deliver,
        maxSteps: 32,
      });

      return controller.stream({
        modelMessages,
        requestContext,
        tracingOptions: { metadata: turnAttributes },
        providerOptions: {
          openai: {
            ...providerOptions.openai,
            reasoningEffort: "medium",
            reasoningSummary: "concise",
            truncation: "auto",
          },
        },
        onSteered: async () => {
          input = continuedHistory();
          return buildWindowedMessages(false);
        },
        onMalformedInput: async (error) => {
          recordFailure(error, turnSpan);
          turnSpan.setAttribute("spellsource.tool_input_retry", true);
          await response.flush();
          input = continuedHistory();
          const history = await buildWindowedMessages(false);
          return [
            ...history,
            {
              role: "system",
              content:
                "The last tool input was incomplete and did not execute. Correct just that call. " +
                "Use compact JSON and smaller batches where possible. Do not repeat completed actions.",
            },
          ];
        },
        onRetryCompaction: async (streamErr) => {
          if (forceCompact || input.length < 2 || !isContextLengthOverflowError(streamErr)) return null;
          return buildWindowedMessages(true);
        },
        onStepUsage: (stepUsage) => {
          const stepContext = (stepUsage.inputTokens ?? 0) + (stepUsage.outputTokens ?? 0);
          if (stepContext > 0) lastStepContextTokens = stepContext;
        },
        messageMetadata: ({ part }) => {
          if (part.type !== "finish") return undefined;
          usage = part.totalUsage;
          return {
            engine: "mastra",
            promptCacheKey,
            cacheReadTokens: extractCacheReadTokens(part.totalUsage),
            promptTokens: part.totalUsage?.inputTokens ?? 0,
            completionTokens: part.totalUsage?.outputTokens ?? 0,
          };
        },
      });
    };

    let stream: ReadableStream<UIMessageChunk>;
    try {
      stream = await otelContext.with(turnContext, () => startTurn(attachments.model));
    } catch (startErr) {
      recordFailure(startErr, turnSpan);
      turnSpan.end();
      throw startErr;
    }

    await namingConversation;

    const row = assistantRow;
    turnLoopLaunched = true;
    void otelContext.with(turnContext, async () => {
      try {
        let promptTokens = 0,
          completionTokens = 0;
        for (;;) {
          let streamFailed = false;
          const status = await response.consume(stream, (failure) => {
            streamFailed = true;
            recordFailure(failure, turnSpan);
          });
          const turnPrompt = usage?.inputTokens ?? 0,
            turnCompletion = usage?.outputTokens ?? 0;
          promptTokens += turnPrompt;
          completionTokens += turnCompletion;
          if (usage)
            await quotaManager.recordUsage(gqlClient, {
              userSub,
              projectId,
              kind: "LLM_TURN",
              modelOrQueue: choice.modelId,
              promptTokens: turnPrompt,
              completionTokens: turnCompletion,
              cachedTokens: extractCacheReadTokens(usage),
            });
          const next =
            status === "COMPLETE" && !response.signal.aborted
              ? await queue.nextTurn(assistantMessageId, { forAuthorSub: userSub })
              : undefined;
          if (!next) {
            if (status === "COMPLETE" && !response.signal.aborted) {
              const postTurnMessages = continuedHistory();
              const preview = await prepareCachePreservingThreadWindow({
                messages: postTurnMessages,
                threadId: thread.id,
                userSub,
                generationContext: headState.getGenerationContext(),
                model: model as unknown as Parameters<typeof prepareCachePreservingThreadWindow>[0]["model"],
                skipAutoCompact: true,
              });
              const activeTokens = Math.max(lastStepContextTokens, preview.estimatedActiveTokens);
              const compactionThreshold = resolveCompactionMaxActiveTokens(choice.contextTokens);
              if (activeTokens >= compactionThreshold && preview.activeMessages.length >= 1) {
                const compactionId = `compact-${assistantMessageId}`;
                getAuthoringSharingService().publishThreadEvent({
                  type: "COMPACTING",
                  threadId: thread.id,
                  actorSub: userSub,
                  messageId: assistantMessageId,
                  timestamp: new Date().toISOString(),
                });
                response.append({
                  type: "data-compaction",
                  id: compactionId,
                  data: { id: compactionId, status: "running", beforeTokens: activeTokens },
                });
                try {
                  const compacted = await prepareCachePreservingThreadWindow({
                    messages: postTurnMessages,
                    threadId: thread.id,
                    userSub,
                    generationContext: headState.getGenerationContext(),
                    model: model as unknown as Parameters<typeof prepareCachePreservingThreadWindow>[0]["model"],
                    compactAll: true,
                    onCheckpointPersisted: persistCompaction,
                    abortSignal: response.signal,
                  });
                  if (compacted.summarizerUsage) {
                    await quotaManager
                      .recordUsage(gqlClient, {
                        userSub,
                        projectId,
                        kind: "LLM_TURN",
                        modelOrQueue: choice.modelId,
                        promptTokens: compacted.summarizerUsage.inputTokens ?? 0,
                        completionTokens: compacted.summarizerUsage.outputTokens ?? 0,
                        cachedTokens: extractCacheReadTokens(compacted.summarizerUsage),
                      })
                      .catch(() => undefined);
                  }
                  turnSpan.setAttribute("spellsource.compaction.post_turn", true);
                  turnSpan.setAttribute("spellsource.compaction.compacted_messages", compacted.compactedMessageCount);
                  response.append({
                    type: "data-compaction",
                    id: compactionId,
                    data: {
                      id: compactionId,
                      status: "done",
                      compactedMessages: compacted.compactedMessageCount,
                      beforeTokens: activeTokens,
                      afterTokens: compacted.estimatedActiveTokens,
                    },
                  });
                  getAuthoringSharingService().publishThreadEvent({
                    type: "COMPACTED",
                    threadId: thread.id,
                    actorSub: userSub,
                    messageId: assistantMessageId,
                    timestamp: new Date().toISOString(),
                  });
                } catch {
                  response.append({
                    type: "data-compaction",
                    id: compactionId,
                    data: { id: compactionId, status: "failed", beforeTokens: activeTokens },
                  });
                }
                await response.flush();
              }
            }
            if (status === "ERROR") {
              turnSpan.setAttribute("error", true);
              if (!streamFailed) turnSpan.setStatus({ code: SpanStatusCode.ERROR, message: "Chat stream interrupted" });
            }
            turnSpan.setAttribute("gen_ai.usage.input_tokens", promptTokens);
            turnSpan.setAttribute("gen_ai.usage.output_tokens", completionTokens);
            turnSpan.setAttribute("spellsource.turn_status", status);
            await gqlClient.upsertChatMessage({
              ...row,
              partsJson: response.savedParts(),
              status,
              producedRevisionId,
              modelId: choice.modelId,
              promptTokens,
              completionTokens,
            });
            break;
          }
          deliver(next);
          await response.flush();
          stream = await startTurn(continuedHistory());
        }
      } catch (error) {
        console.error("Could not complete the chat response:", error);
        await recordOpenAiQuotaError(error);
        recordFailure(error, turnSpan);
        response.append({ type: "message-metadata", messageMetadata: { outcome: "failed" } });
        await gqlClient
          .upsertChatMessage({ ...row, partsJson: response.savedParts(), status: "ERROR", producedRevisionId })
          .catch((saveError) => console.error("Could not save failed response:", saveError));
      } finally {
        const reasoningSummary = response.reasoningSummary();
        if (reasoningSummary) {
          turnSpan.setAttribute("spellsource.reasoning", reasoningSummary);
        }
        await response.finish();
        await lease.release();
        const sharingSvc = getAuthoringSharingService();
        sharingSvc.setActiveRunOwner(thread.id, null);
        sharingSvc.publishThreadEvent({
          type: "RUN_FINISHED",
          threadId: thread.id,
          actorSub: userSub,
          messageId: assistantMessageId,
          timestamp: new Date().toISOString(),
        });
        void broadcastProjectRefresh({
          gqlClient,
          projectId,
          type: "PENDING_CHANGES_UPDATED",
          threadId: thread.id,
          actorSub: userSub,
        }).catch(() => undefined);
        if (turnLoopLaunched) {
          turnSpan.end();
        }
      }
    });

    return {
      threadId: thread.id,
      messageId: assistantMessageId,
      promptCacheKey,
      response,
    };
  } catch (error) {
    if (run) {
      if (assistantRow) {
        await gqlClient
          .upsertChatMessage({
            ...assistantRow,
            status: "ERROR",
            partsJson: [{ type: "outcome", outcome: "failed" }],
          })
          .catch((saveError) => console.error("Could not save the failed response:", saveError));
      }
      await run.finish();
    }
    await lease.release();
    throw error;
  }
}
