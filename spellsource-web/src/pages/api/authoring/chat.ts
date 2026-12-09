import { authoringMessageId } from "../../../server/authoring/message-id";
import { randomUUID } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import {
  convertToModelMessages,
  pipeUIMessageStreamToResponse,
  stepCountIs,
  streamText,
  type UIMessage,
} from "ai";
import { getSessionDirect } from "../auth/[...nextauth]";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../../server/authoring/k8s-sandbox-client";
import {
  buildPromptCacheProviderOptions,
  extractCacheReadTokens,
  getAuthoringModelRegistry,
} from "../../../server/authoring/model-registry";
import {
  AuthoringQuotaExceededError,
  getAuthoringQuotaManager,
} from "../../../server/authoring/quotas";
import { AuthoringStreamReplayBuffer } from "../../../server/authoring/stream-buffer";
import {
  AUTHORING_SYSTEM_PROMPT,
  buildDeterministicProjectSummary,
  createAuthoringAgentTools,
} from "../../../server/authoring/tools";

export default async function authoringChatHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method === "GET") {
    const registry = getAuthoringModelRegistry();
    res.status(200).json({
      models: registry.listPublicModels(),
    });
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const session = await getSessionDirect(req);
  const userSub = session?.token?.sub;
  const accessToken = (session?.token?.accessToken as string | undefined) ?? "";

  if (!userSub) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const body = (typeof req.body === "string" ? JSON.parse(req.body) : req.body) as {
    projectId?: string;
    threadId?: string;
    modelId?: string;
    dimetricView?: boolean;
    styleSheetReference?: string;
    messages?: UIMessage[];
  };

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
    email: session?.user?.email ?? undefined,
  });

  try {
    const project = await gqlClient.getProject(projectId);
    if (!project) {
      await lease.release();
      res.status(404).json({ error: `Project ${projectId} not found or access denied by RLS` });
      return;
    }

    const requestedThread = body.threadId === `thread-${projectId}` ? undefined : body.threadId;
    const thread = await gqlClient.ensureChatThread(projectId, requestedThread ?? project.chatThread?.id ?? projectId);
    let generationContext = thread.generationContextJson ?? {
      nextSeriesIndex: 0,
      badges: {},
    };

    const lastUserMessage = uiMessages[uiMessages.length - 1];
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
    const { choice, model } = registry.resolveModel(body.modelId);
    const sandboxClient = new KubernetesAuthoringSandboxClient({
      userSub,
      projectId,
    });

    let producedRevisionId: string | null = null;

    const tools = createAuthoringAgentTools({
      dimetricView: body.dimetricView === true,
      styleSheetReference: body.styleSheetReference,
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
        if (nextCtx.nextSeriesIndex >= (generationContext.nextSeriesIndex ?? 0)) generationContext = nextCtx;
      },
      onRevisionProduced: (revId) => {
        producedRevisionId = revId;
      },
    });

    const projectContextSummary = buildDeterministicProjectSummary(project, generationContext);
    const providerOptions = buildPromptCacheProviderOptions("spellsource-authoring", project.id);
    const promptCacheKey = providerOptions.openai.promptCacheKey;

    const modelMessages = await convertToModelMessages(uiMessages, { tools });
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

    let lastObservedCacheReadTokens = 0;

    const result = streamText({
      model,
      system: AUTHORING_SYSTEM_PROMPT,
      messages: modelMessages,
      tools,
      providerOptions,
      stopWhen: stepCountIs(14),
      onChunk: ({ chunk }) => {
        replayBuffer.appendChunk(chunk as unknown as Record<string, unknown>);
      },
      onFinish: async ({ usage, steps }) => {
        try {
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
            partsJson: steps.flatMap(step => [
              ...(step.text ? [{ type: "text", text: step.text }] : []),
              ...step.toolResults.map(tr => ({
                type: "tool-result",
                toolName: tr.toolName,
                toolCallId: tr.toolCallId,
                input: tr.input,
                output: tr.output,
              })),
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
    });

    res.setHeader("X-Spellsource-Thread-Id", thread.id);
    res.setHeader("X-Spellsource-Message-Id", assistantMessageId);
    res.setHeader("X-Spellsource-Prompt-Cache-Key", promptCacheKey);
    res.setHeader("X-Spellsource-Cached-Prompt-Tokens", String(lastObservedCacheReadTokens));
    pipeUIMessageStreamToResponse({
      response: res,
      stream: result.toUIMessageStream({
        messageMetadata: ({ part }) => {
          if (part.type === "finish") {
            const cacheReadTokens = extractCacheReadTokens(part.totalUsage);
            return {
              promptCacheKey,
              cacheReadTokens,
              promptTokens: part.totalUsage?.inputTokens ?? 0,
              completionTokens: part.totalUsage?.outputTokens ?? 0,
            };
          }
          return undefined;
        },
      }),
      keepAliveMs: 15_000,
    });
  } catch (error) {
    await lease.release();
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: message });
  }
}
