import {nameNewConversation} from "../../../server/authoring/chat-title";
import {expandFollowUps, userMessage, type FollowUp} from "../../../lib/authoring-follow-up";
import {restoreAuthoringMessages} from "../../../lib/authoring-chat-history";
import {
  injectCompactedObservationsPrefix,
  isContextLengthOverflowError,
  prepareCachePreservingThreadWindow,
  resolveCompactionMaxActiveTokens,
  stripLeakedBinaryToolOutputs,
} from "../../../server/authoring/thread-compaction";
import { AuthoringAgentController } from "../../../server/authoring/agent-controller";
import { ChatQueue } from "../../../server/authoring/chat-queue";
import {artworkConsentForTurn, reviewArtworkRequest} from "../../../server/authoring/artwork-consent";
import {readWorkshopArtifact, readWorkshopArtifactInputSchema} from "../../../server/authoring/workshop-artifact-tools";
import { prepareChatAttachments } from "../../../server/authoring/chat-attachments";
import { UserFilesError } from "../../../server/authoring/user-files";
import { recordOpenAiQuotaError } from "../../../server/authoring/openai-credit-metrics";
import {
  context as otelContext,
  SpanKind,
  SpanStatusCode,
  trace as otelTrace,
} from "@opentelemetry/api";
import type { MastraLanguageModel, ToolsInput } from "@mastra/core/agent";
import {
  convertToModelMessages,
  pipeUIMessageStreamToResponse,
  type UIMessage,
  type UIMessageChunk,
} from "ai";
import { randomUUID } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { AuthoringGraphQLDataClient, type AuthoringChatMessageRecord } from "../../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../../server/authoring/k8s-sandbox-client";
import { authoringMessageId } from "../../../server/authoring/message-id";
import {
  buildPromptCacheProviderOptions,
  extractCacheReadTokens,
  getAuthoringModelRegistry,
} from "../../../server/authoring/model-registry";
import {
  AuthoringQuotaExceededError,
  getAuthoringQuotaManager,
} from "../../../server/authoring/quotas";
import {
  parseNextApiJsonBody,
  requireAuthoringApiAuth,
} from "../../../server/authoring/request-auth";
import { ChatRun, ChatRunActiveError, chunkStream } from "../../../server/authoring/chat-runs";
import { createProjectHeadStateLoader } from "../../../server/authoring/project-head-state";
import {
  ENDUSER_ID_ATTR,
  getSpellsourceTracer,
  recordFailure,
  withBaggageEntries,
} from "../../../server/telemetry/tracing";
import {
  buildDeterministicProjectSummary,
  createAuthoringAgentTools,
} from "../../../server/authoring/tools";
import {
  buildAuthoringRequestContext,
  getSpellsourceMastra,
  SPELLSOURCE_AUTHORING_AGENT_KEY,
} from "../../../server/mastra";

export default async function authoringChatHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method === "GET") {
    const registry = getAuthoringModelRegistry();
    const { workspace } = await getSpellsourceMastra();
    const skills = await workspace.skills?.list();
    res.status(200).json({
      engine: "mastra",
      models: registry.listPublicModels(),
      skills: (skills ?? []).map((s) => ({
        name: s.name,
        description: s.description,
      })),
    });
    return;
  }

  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["POST"] });
  if (!auth) return;
  const { userSub, accessToken } = auth;

  const body = parseNextApiJsonBody<{
    projectId?: string;
    threadId?: string;
    modelId?: string;
    dimetricView?: boolean;
    messages?: UIMessage[];
  }>(req);

  const projectId = body.projectId?.trim();
  if (!projectId) {
    res.status(400).json({ error: "projectId is required" });
    return;
  }

  const uiMessages = Array.isArray(body.messages) ? body.messages : [];
  if (uiMessages.length === 0) {
    res.status(400).json({ error: "messages array must not be empty" });
    return;
  }

  const quotaManager = getAuthoringQuotaManager();
  let lease;
  try {
    lease = await quotaManager.acquireLease(userSub, "LLM_STREAM", 1, true);
  } catch (err) {
    if (err instanceof AuthoringQuotaExceededError) {
      res.status(err.statusCode).json({ error: err.message, resourceKind: err.resourceKind });
      return;
    }
    throw err;
  }

  const gqlClient = new AuthoringGraphQLDataClient({
    userSub,
    accessToken,
    email: auth.email,
  });

  let run: ChatRun | undefined;
  let assistantRow: AuthoringChatMessageRecord | undefined;
  try {
    const project = await gqlClient.getProject(projectId);
    if (!project) {
      await lease.release();
      res.status(404).json({ error: `Project ${projectId} not found or access denied by RLS` });
      return;
    }

    const requestedThread = body.threadId === `thread-${projectId}` ? undefined : body.threadId;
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

    const attachments = await prepareChatAttachments(expandFollowUps(uiMessages), userSub, accessToken, async ref => {
      const parsed = readWorkshopArtifactInputSchema.safeParse(ref);
      if (!parsed.success) throw new UserFilesError(400, "Invalid chat reference.");
      return readWorkshopArtifact(gqlClient, userSub, parsed.data);
    });
    const lastUserMessage = attachments.saved.at(-1);
    let savedUserMessageId: string | undefined;
    if (lastUserMessage && lastUserMessage.role === "user") {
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
            .catch(error => console.warn("Could not name the conversation:", error))
        : Promise.resolve();

    const registry = getAuthoringModelRegistry();
    const { choice, model } = registry.resolveModel();
    const sandboxClient = new KubernetesAuthoringSandboxClient({
      userSub,
      projectId,
    });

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

    const consentFor = (message: UIMessage | undefined) => artworkConsentForTurn(message, async () => {
      if (message !== lastUserMessage) return undefined;
      const history = await gqlClient.getThreadMessages(thread.id);
      const current = history.findIndex(m => m.id === authoringMessageId(thread.id, lastUserMessage!.id));
      const prior = current > 0 ? history[current - 1] : undefined;
      return prior?.role === "assistant" && prior.status === "COMPLETE" ? prior : undefined;
    }, async input => {
      const {object, usage} = await reviewArtworkRequest(model, input);
      await quotaManager.recordUsage(gqlClient, {userSub, projectId, kind:"LLM_TURN", modelOrQueue:choice.modelId,
        promptTokens:usage.inputTokens ?? 0, completionTokens:usage.outputTokens ?? 0, cachedTokens:extractCacheReadTokens(usage)});
      return object;
    });
    let authorizeArtwork = consentFor(lastUserMessage);
    const queue = new ChatQueue(thread.id, userSub);
    const deliver = (item: FollowUp) => {
      authorizeArtwork = consentFor(userMessage(item));
      response.append({type:"data-followUp", data:item});
    };
    const tools = createAuthoringAgentTools({
      assistantMessageId,
      authorizeArtwork: change => authorizeArtwork(change),
      accessToken,
      dimetricView: body.dimetricView === true,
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
      const history = restoreAuthoringMessages([{...currentAssistantRow, partsJson: response.savedParts()}]);
      const previous = expandFollowUps(history).map(message => ({
        ...message, parts: message.parts.filter(part => part.type !== "reasoning"),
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
          // Codex-style prophylactic compaction runs after a completed turn, not on the incoming user message.
          // Only emergency overflow recovery (`compact === true`) compacts mid-turn.
          forceCompact: compact,
          skipAutoCompact: !compact,
          onCheckpointPersisted: persistCompaction,
          abortSignal: response.signal,
        });

        if (windowed.compactedThisTurn) {
          turnSpan.setAttribute("spellsource.compaction.triggered", true);
          turnSpan.setAttribute("spellsource.compaction.compacted_messages", windowed.compactedMessageCount);
          turnSpan.setAttribute(
            "spellsource.compaction.count",
            windowed.checkpoint?.compactionCount ?? 1
          );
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
          await convertToModelMessages(windowed.activeMessages, { tools })
        );
        const nextMessages = injectCompactedObservationsPrefix(converted, windowed.observations);
        const latestProjectSummary = buildDeterministicProjectSummary(
          project,
          headState.getGenerationContext()
        );
        const user = nextMessages.findLast(msg => msg.role === "user");
        if (user) {
          const suffix = `\n\n[Active Project Summary]\n${latestProjectSummary}`;
          if (typeof user.content === "string") user.content += suffix;
          else user.content = [...user.content, {type: "text", text: suffix}];
        }
        return nextMessages;
      };

      const modelMessages = await buildWindowedMessages(forceCompact);
      const controller = new AuthoringAgentController({
        agent: authoringAgent,
        queue,
        threadId: thread.id,
        messageId: assistantMessageId,
        signal: response.signal,
        deliver,
        maxSteps: 32,
      });

      return controller.stream({
        modelMessages,
        requestContext,
        tracingOptions: {
          metadata: turnAttributes,
        },
        providerOptions: {
          openai: {
            ...providerOptions.openai,
            reasoningEffort: "medium",
            reasoningSummary: "concise",
            truncation: "auto",
          },
        },
        onMalformedInput: async error => {
          recordFailure(error, turnSpan);
          turnSpan.setAttribute("spellsource.tool_input_retry", true);
          // Flush before reconstructing the prompt so completed writes and
          // mid-stream user corrections survive the generation restart.
          await response.flush();
          input = continuedHistory();
          const history = await buildWindowedMessages(false);
          return [...history, {
            role: "system",
            content: "The last tool input was incomplete and did not execute. Correct just that call. " +
              "Use compact JSON and smaller batches where possible. Do not repeat completed actions.",
          }];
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
    res.setHeader("X-Spellsource-Agent-Engine", "mastra");
    res.setHeader("X-Spellsource-Thread-Id", thread.id);
    res.setHeader("X-Spellsource-Message-Id", assistantMessageId);
    res.setHeader("X-Spellsource-Prompt-Cache-Key", promptCacheKey);
    res.setHeader("X-Resumable-Stream-Id", assistantMessageId);

    const row = assistantRow;
    turnLoopLaunched = true;
    void otelContext.with(turnContext, async () => {
      try {
        let promptTokens = 0, completionTokens = 0;
        // Keep one resumable stream and lease across turns. Each explicit
        // follow-up starts a fresh model call with its own step and usage budget.
        for (;;) {
          let streamFailed = false;
          const status = await response.consume(stream, failure => {
            streamFailed = true;
            recordFailure(failure, turnSpan);
          });
          const turnPrompt = usage?.inputTokens ?? 0, turnCompletion = usage?.outputTokens ?? 0;
          promptTokens += turnPrompt;
          completionTokens += turnCompletion;
          if (usage) await quotaManager.recordUsage(gqlClient, {
            userSub, projectId, kind: "LLM_TURN", modelOrQueue: choice.modelId,
            promptTokens: turnPrompt, completionTokens: turnCompletion, cachedTokens: extractCacheReadTokens(usage),
          });
          const next = status === "COMPLETE" && !response.signal.aborted ? await queue.nextTurn(assistantMessageId) : undefined;
          if (!next) {
            if (status === "COMPLETE" && !response.signal.aborted) {
              // Codex-style prophylactic post-turn compaction: after a turn finishes above the threshold,
              // compact older history while showing live progress so the next user message starts fast.
              const postTurnMessages = continuedHistory();
              const preview = await prepareCachePreservingThreadWindow({
                messages: postTurnMessages,
                threadId: thread.id,
                userSub,
                generationContext: headState.getGenerationContext(),
                model: model as unknown as Parameters<typeof prepareCachePreservingThreadWindow>[0]["model"],
                skipAutoCompact: true,
              });
              // Measure single-step context size (last step's input+output tokens), NEVER cumulative
              // `part.totalUsage.inputTokens` which sums across all tool-calling steps in a turn.
              const activeTokens = Math.max(lastStepContextTokens, preview.estimatedActiveTokens);
              const compactionThreshold = resolveCompactionMaxActiveTokens(choice.contextTokens);
              if (activeTokens >= compactionThreshold && preview.activeMessages.length >= 1) {
                const compactionId = `compact-${assistantMessageId}`;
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
                } catch {
                  response.append({
                    type: "data-compaction",
                    id: compactionId,
                    data: { id: compactionId, status: "failed", beforeTokens: activeTokens },
                  });
                }
              }
            }
            if (status === "ERROR") {
              turnSpan.setAttribute("error", true);
              if (!streamFailed) turnSpan.setStatus({code: SpanStatusCode.ERROR, message: "Chat stream interrupted"});
            }
            turnSpan.setAttribute("gen_ai.usage.input_tokens", promptTokens);
            turnSpan.setAttribute("gen_ai.usage.output_tokens", completionTokens);
            turnSpan.setAttribute("spellsource.turn_status", status);
            await gqlClient.upsertChatMessage({
              ...row, partsJson: response.savedParts(), status, producedRevisionId, modelId: choice.modelId, promptTokens, completionTokens,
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
        response.append({type:"message-metadata", messageMetadata:{outcome:"failed"}});
        await gqlClient.upsertChatMessage({...row, partsJson: response.savedParts(), status:"ERROR", producedRevisionId})
          .catch(saveError => console.error("Could not save failed response:", saveError));
      } finally {
        const reasoningSummary = response.reasoningSummary();
        if (reasoningSummary) {
          turnSpan.setAttribute("spellsource.reasoning", reasoningSummary);
        }
        await response.finish();
        await lease.release();
        if (turnLoopLaunched) {
          turnSpan.end();
        }
      }
    });

    // This browser is one reader. Closing it leaves the response running.
    const closed = new AbortController();
    res.on("close", () => closed.abort());
    pipeUIMessageStreamToResponse({
      response: res,
      stream: chunkStream(response.read(closed.signal)),
      keepAliveMs: 15_000,
    });
  } catch (error) {
    if (run) {
      if (assistantRow) {
        await gqlClient.upsertChatMessage({ ...assistantRow, status: "ERROR", partsJson: [{ type: "outcome", outcome: "failed" }] })
          .catch(saveError => console.error("Could not save the failed response:", saveError));
      }
      await run.finish();
    }
    await lease.release();
    if (error instanceof UserFilesError) { res.status(error.status).json({error: error.message}); return; }
    if (error instanceof ChatRunActiveError) { res.status(error.statusCode).json({error: error.message}); return; }
    recordFailure(error);
    res.status(500).json({ error: "Could not send the message. Try again." });
  }
}

export const config = { api: { bodyParser: { sizeLimit: "14mb" }, responseLimit: false } };
