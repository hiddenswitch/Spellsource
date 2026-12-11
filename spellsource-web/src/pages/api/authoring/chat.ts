import {artworkConsentForTurn, reviewArtworkRequest} from "../../../server/authoring/artwork-consent";
import {readWorkshopArtifact, readWorkshopArtifactInputSchema} from "../../../server/authoring/workshop-artifact-tools";
import { prepareChatAttachments } from "../../../server/authoring/chat-attachments";
import { UserFilesError } from "../../../server/authoring/user-files";
import { toAISdkStream } from "@mastra/ai-sdk";
import type { MastraLanguageModel, ToolsInput } from "@mastra/core/agent";
import {
  convertToModelMessages,
  pipeUIMessageStreamToResponse,
  type UIMessage,
  type UIMessageChunk,
} from "ai";
import { randomUUID } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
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
import { AuthoringStreamReplayBuffer } from "../../../server/authoring/stream-buffer";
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
    styleSheetReference?: string;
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
    let generationContext = thread.generationContextJson ?? {
      nextSeriesIndex: 0,
      badges: {},
    };

    const attachments = await prepareChatAttachments(uiMessages, userSub, accessToken, async ref => {
      const parsed = readWorkshopArtifactInputSchema.safeParse(ref);
      if (!parsed.success) throw new UserFilesError(400, "Invalid chat reference.");
      return readWorkshopArtifact(gqlClient, userSub, parsed.data);
    });
    const lastUserMessage = attachments.saved.at(-1);
    if (lastUserMessage && lastUserMessage.role === "user") {
      await gqlClient.upsertChatMessage({
        id: authoringMessageId(thread.id, lastUserMessage.id),
        threadId: thread.id,
        projectId,
        authorSub: userSub,
        role: "user",
        partsJson: (lastUserMessage.parts as unknown[]) ?? [],
        status: "COMPLETE",
        createdAt: new Date().toISOString(),
      });
    }

    const assistantMessageId = randomUUID();
    const replayBuffer = new AuthoringStreamReplayBuffer({
      threadId: thread.id,
      projectId,
      messageId: assistantMessageId,
      gqlClient,
    });

    await gqlClient.upsertChatMessage({
      id: assistantMessageId,
      threadId: thread.id,
      projectId,
      authorSub: userSub,
      role: "assistant",
      partsJson: [],
      status: "STREAMING",
      createdAt: new Date().toISOString(),
    });

    const registry = getAuthoringModelRegistry();
    const { choice, model } = registry.resolveModel();
    const sandboxClient = new KubernetesAuthoringSandboxClient({
      userSub,
      projectId,
    });

    let producedRevisionId: string | null = null;

    const authorizeArtwork = artworkConsentForTurn(lastUserMessage, async () => {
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
    const tools = createAuthoringAgentTools({
      assistantMessageId,
      authorizeArtwork,
      accessToken,
      dimetricView: body.dimetricView === true,
      styleSheetReference: body.styleSheetReference,
      attachedImageReference: attachments.attachedImageReference,
      userSub,
      projectId,
      threadId: thread.id,
      gqlClient,
      sandboxClient,
      quotaManager,
      getHeadState: async () => {
        const latest = (await gqlClient.getProject(projectId)) ?? project;
        return {
          headRevisionId: latest.headRevisionId,
          cardsMap: latest.headRevision?.cardsMap ?? {},
          encounterSpec: latest.headRevision?.encounterSpec ?? null,
          testsMap: latest.headRevision?.testsMap ?? {},
          generationContext,
        };
      },
      onGenerationContextUpdated: async (nextCtx) => {
        if (nextCtx.nextSeriesIndex >= (generationContext.nextSeriesIndex ?? 0)) {
          generationContext = nextCtx;
        }
      },
      onRevisionProduced: (revId) => {
        producedRevisionId = revId;
      },
    });

    const projectContextSummary = buildDeterministicProjectSummary(project, generationContext);
    const providerOptions = buildPromptCacheProviderOptions("spellsource-authoring", project.id);
    const promptCacheKey = providerOptions.openai.promptCacheKey;

    const modelMessages = await convertToModelMessages(attachments.model, { tools });
    for (let idx = modelMessages.length - 1; idx >= 0; idx--) {
      const msg = modelMessages[idx];
      if (msg.role === "user") {
        const suffix = `\n\n[Active Project Summary]\n${projectContextSummary}`;
        if (typeof msg.content === "string") {
          msg.content = `${msg.content}${suffix}`;
        } else if (Array.isArray(msg.content)) {
          msg.content = [...msg.content, { type: "text", text: suffix }];
        }
        break;
      }
    }

    const { mastra } = await getSpellsourceMastra();
    const authoringAgent = mastra.getAgent(SPELLSOURCE_AUTHORING_AGENT_KEY);
    const requestContext = buildAuthoringRequestContext({
      userSub,
      projectId,
      threadId: thread.id,
      model: model as unknown as MastraLanguageModel,
      tools: tools as unknown as ToolsInput,
    });

    let lastObservedCacheReadTokens = 0;

    const mastraStream = await authoringAgent.stream(
      modelMessages as unknown as Parameters<typeof authoringAgent.stream>[0],
      {
        requestContext,
        maxSteps: 16,
        providerOptions: { openai: { ...providerOptions.openai, reasoningEffort: "medium" } },
        onChunk: (chunk) => {
          replayBuffer.appendChunk(chunk as unknown as Record<string, unknown>);
        },
        onFinish: async (event) => {
          try {
            const usage = event.totalUsage ?? event.usage;
            const cacheReadTokens = extractCacheReadTokens(usage);
            lastObservedCacheReadTokens = cacheReadTokens;
            if (!res.headersSent) {
              res.setHeader("X-Spellsource-Cached-Prompt-Tokens", String(cacheReadTokens));
            }
            replayBuffer.appendChunk({
              type: "usage-summary",
              promptCacheKey,
              promptTokens: usage?.inputTokens ?? 0,
              completionTokens: usage?.outputTokens ?? 0,
              cacheReadTokens,
            });
            await replayBuffer.finalize("COMPLETE");
            await gqlClient.upsertChatMessage({
              id: assistantMessageId,
              threadId: thread.id,
              projectId,
              authorSub: userSub,
              role: "assistant",
              partsJson: (event.steps ?? []).flatMap((step) => [
                ...(step.text ? [{ type: "text", text: step.text }] : []),
                ...(step.toolResults ?? []).map((tr) => {
                  const payload = (
                    "payload" in tr && tr.payload
                      ? tr.payload
                      : (tr as unknown as {
                          toolName?: string;
                          toolCallId?: string;
                          input?: unknown;
                          output?: unknown;
                        })
                  ) as {
                    toolName?: string;
                    toolCallId?: string;
                    args?: unknown;
                    result?: unknown;
                    input?: unknown;
                    output?: unknown;
                  };
                  return {
                    type: "tool-result",
                    toolName: payload.toolName ?? "",
                    toolCallId: payload.toolCallId ?? "",
                    input: payload.args ?? payload.input ?? {},
                    output: payload.result ?? payload.output ?? null,
                  };
                }),
              ]),
              producedRevisionId,
              modelId: choice.modelId,
              promptTokens: usage?.inputTokens ?? 0,
              completionTokens: usage?.outputTokens ?? 0,
              status: "COMPLETE",
              createdAt: new Date().toISOString(),
            });
            await quotaManager.recordUsage(gqlClient, {
              userSub,
              projectId,
              kind: "LLM_TURN",
              modelOrQueue: choice.modelId,
              promptTokens: usage?.inputTokens ?? 0,
              completionTokens: usage?.outputTokens ?? 0,
              cachedTokens: cacheReadTokens,
            });
          } finally {
            await lease.release();
          }
        },
        onAbort: async () => {
          await replayBuffer.finalize("ERROR").catch(() => undefined);
          await lease.release();
        },
        onError: async () => {
          await replayBuffer.finalize("ERROR").catch(() => undefined);
          await lease.release();
        },
      }
    );

    res.setHeader("X-Spellsource-Agent-Engine", "mastra");
    res.setHeader("X-Spellsource-Thread-Id", thread.id);
    res.setHeader("X-Spellsource-Message-Id", assistantMessageId);
    res.setHeader("X-Spellsource-Prompt-Cache-Key", promptCacheKey);
    res.setHeader("X-Spellsource-Cached-Prompt-Tokens", String(lastObservedCacheReadTokens));

    const uiMessageStream = toAISdkStream(mastraStream, {
      from: "agent",
      version: "v7",
      messageMetadata: ({ part }) => {
        if (part.type === "finish") {
          const cacheReadTokens = extractCacheReadTokens(part.totalUsage);
          return {
            engine: "mastra",
            promptCacheKey,
            cacheReadTokens,
            promptTokens: part.totalUsage?.inputTokens ?? 0,
            completionTokens: part.totalUsage?.outputTokens ?? 0,
          };
        }
        return undefined;
      },
    }) as unknown as ReadableStream<UIMessageChunk>;

    pipeUIMessageStreamToResponse({
      response: res,
      stream: uiMessageStream,
      keepAliveMs: 15_000,
    });
  } catch (error) {
    await lease.release();
    if (error instanceof UserFilesError) { res.status(error.status).json({error: error.message}); return; }
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: message });
  }
}

export const config = { api: { bodyParser: { sizeLimit: "14mb" } } };
