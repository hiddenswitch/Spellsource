/**
 * @jest-environment node
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { printSchema } from "graphql";
import { createClient } from "graphql-ws";
import WebSocket from "ws";
import type { UIMessage, UIMessageChunk } from "ai";
import {
  AuthoringConversationDocument,
  AuthoringFollowUpsDocument,
  EnqueueAuthoringFollowUpDocument,
  RemoveAuthoringFollowUpDocument,
} from "../../__generated__/client";
import { createApolloClientWithDispose } from "../../lib/apollo";
import { activeResponseStorage, stopResponse } from "../../lib/authoring-chat-connection";
import { GraphQLAuthoringChatTransport } from "../../lib/authoring-graphql-transport";
import {
  createAuthoringAgentGraphQLSchema,
  createAuthoringGraphQLHttpHandler,
  createAuthoringGraphQLWsServer,
} from "../../server/authoring/graphql-subgraph";
import { ChatQueue } from "../../server/authoring/chat-queue";
import { ChatRun, compactSavedPartsForWire } from "../../server/authoring/chat-runs";
import { resetAuthoringModelRegistryForTests } from "../../server/authoring/model-registry";
import { getSpellsourceMastra } from "../../server/mastra";

interface GqlJsonResponse {
  data?: Record<string, unknown>;
  errors?: Array<{ message: string }>;
}

async function postGraphQL(
  url: string,
  body: { query: string; variables?: Record<string, unknown> },
  token?: string
): Promise<{ status: number; json: GqlJsonResponse }> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as GqlJsonResponse };
}

describe("Authoring Agent GraphQL Subgraph (HTTP + graphql-ws Subscriptions) & Mastra Live Hot-Reload", () => {
  const origEnv = { ...process.env };
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spellsource-gql-subgraph-"));
    resetAuthoringModelRegistryForTests();
  });

  afterEach(() => {
    process.env = { ...origEnv };
    resetAuthoringModelRegistryForTests();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("serves GraphQL introspection, enforces auth, handles follow-ups & conversation queries, and streams live ChatRun chunks + stop over graphql-ws", async () => {
    const threadId = "11111111-1111-4111-8111-111111111111";
    const assistantMsgId = "22222222-2222-4222-8222-222222222222";
    const storedMessages = [
      {
        id: "33333333-3333-4333-8333-333333333333",
        threadId,
        projectId: "proj-1",
        authorSub: "user-1",
        role: "user" as const,
        status: "COMPLETE" as const,
        partsJson: [{ type: "text", text: "Create a Brass Owl card" }],
        createdAt: "2026-12-28T00:00:00Z",
      },
      {
        id: assistantMsgId,
        threadId,
        projectId: "proj-1",
        authorSub: "user-1",
        role: "assistant" as const,
        status: "STREAMING" as const,
        partsJson: [],
        createdAt: "2026-12-28T00:00:01Z",
      },
    ];

    const events: Array<{ threadId: string; projectId: string; messageId: string; seq: number; chunkJson: unknown; createdAt: string }> = [];
    const fakeDataClient = {
      canReadThread: async (id: string) => id === threadId,
      getThreadMessages: async (id: string) => (id === threadId ? storedMessages : []),
      updateChatMessage: async () => undefined,
      upsertChatMessage: async () => undefined,
      appendStreamEvents: async (batch: typeof events) => {
        events.push(...batch);
      },
      getStreamEvents: async (_t: string, afterSeq: number, mid: string) =>
        events.filter((e) => e.messageId === mid && e.seq > afterSeq),
    };

    const queues = new Map<string, ChatQueue>();
    let launchedRun: ChatRun | null = null;
    const schema = createAuthoringAgentGraphQLSchema({
      createDataClient: () => fakeDataClient,
      createQueue: (tid, sub) => {
        const key = `${tid}:${sub}`;
        let q = queues.get(key);
        if (!q) {
          q = new ChatQueue(tid, sub);
          queues.set(key, q);
        }
        return q;
      },
      launchChatTurnFn: async ({ threadId: tid }) => {
        const resolvedTid = tid || threadId;
        launchedRun = await ChatRun.claim({
          threadId: resolvedTid,
          messageId: assistantMsgId,
          projectId: "proj-1",
          gqlClient: fakeDataClient as never,
        });
        const stream = new ReadableStream<UIMessageChunk>({
          start(controller) {
            controller.enqueue({ type: "start" } as UIMessageChunk);
            controller.enqueue({ type: "text-start", id: "t-gql" } as UIMessageChunk);
            controller.enqueue({ type: "text-delta", id: "t-gql", delta: "Pure GraphQL stream!" } as UIMessageChunk);
            controller.enqueue({ type: "text-end", id: "t-gql" } as UIMessageChunk);
            controller.enqueue({ type: "finish" } as UIMessageChunk);
            controller.close();
          },
        });
        void launchedRun.consume(stream).then(async () => {
          await fakeDataClient.upsertChatMessage();
          await launchedRun?.finish();
        });
        return { threadId: resolvedTid, messageId: assistantMsgId };
      },
    });

    const resolveAuth = async (req: http.IncomingMessage & { cookies?: Record<string, string> }) => {
      const authHeader = String(req.headers.authorization || "");
      const cookieHeader = String(req.headers.cookie || "");
      if (authHeader === "Bearer valid-test-token" || cookieHeader.includes("next-auth.session-token=valid-cookie")) {
        return { userSub: "user-1", accessToken: "valid-test-token" };
      }
      return null;
    };

    const httpHandler = createAuthoringGraphQLHttpHandler(schema, resolveAuth);
    const { wss, dispose } = createAuthoringGraphQLWsServer(schema, resolveAuth);

    const server = http.createServer((req, res) => {
      void httpHandler(req, res);
    });
    server.on("upgrade", (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const httpUrl = `http://127.0.0.1:${port}/graphql`;
    const wsUrl = `ws://127.0.0.1:${port}/subscriptions`;

    try {
      // 1. Introspection works without auth so spellsource-graphql can stitch on startup
      const introspect = await postGraphQL(httpUrl, {
        query: "{ __schema { queryType { name } mutationType { name } subscriptionType { name } } }",
      });
      expect(introspect.status).toBe(200);
      expect(introspect.json.errors).toBeUndefined();
      expect(introspect.json.data?.__schema).toEqual({
        queryType: { name: "Query" },
        mutationType: { name: "Mutation" },
        subscriptionType: { name: "Subscription" },
      });

      // 2. Non-introspection query without token is rejected
      const unauth = await postGraphQL(httpUrl, {
        query: "{ authoringAgentStatus { activeRuns draining } }",
      });
      expect(unauth.json.errors?.[0]?.message).toContain("UNAUTHENTICATED");

      // 2b. Browser cookie-authenticated GraphQL request succeeds without Bearer header
      const cookieRes = await fetch(httpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: "next-auth.session-token=valid-cookie",
        },
        body: JSON.stringify({ query: "{ authoringAgentStatus { draining } }" }),
      });
      const cookieJson = (await cookieRes.json()) as GqlJsonResponse;
      expect(cookieJson.errors).toBeUndefined();
      expect((cookieJson.data?.authoringAgentStatus as { draining: boolean }).draining).toBe(false);

      // 3. Authenticated agent status returns skills + models + runtime state
      process.env.OPENAI_API_KEY = "sk-test-gql";
      const statusRes = await postGraphQL(
        httpUrl,
        { query: "{ authoringAgentStatus { activeRuns draining skillNames models { id contextTokens } } }" },
        "valid-test-token"
      );
      expect(statusRes.json.errors).toBeUndefined();
      const status = statusRes.json.data?.authoringAgentStatus as {
        activeRuns: number;
        draining: boolean;
        skillNames: string[];
        models: Array<{ id: string; contextTokens: number }>;
      };
      expect(status.draining).toBe(false);
      expect(status.skillNames).toContain("spellsource-art");
      expect(status.models[0]?.contextTokens).toBe(400_000);

      // 4. Start a live ChatRun (mocked LLM chunks) first so steering/queueing & subscriptions attach to an active run!
      const run = await ChatRun.claim({
        threadId,
        messageId: assistantMsgId,
        projectId: "proj-1",
        gqlClient: fakeDataClient as never,
      });

      // Enqueue, list, and remove follow-ups via GraphQL mutations/queries
      const followUpId = "44444444-4444-4444-8444-444444444444";
      const enqRes = await postGraphQL(
        httpUrl,
        {
          query: `mutation($input: EnqueueAuthoringFollowUpInput!) {
            enqueueAuthoringFollowUp(input: $input) { activeMessageId pending { id mode text } }
          }`,
          variables: {
            input: {
              threadId,
              id: followUpId,
              messageId: assistantMsgId,
              text: "Make it 3 mana",
              mode: "steer",
            },
          },
        },
        "valid-test-token"
      );
      expect(enqRes.json.errors).toBeUndefined();
      expect(
        (enqRes.json.data?.enqueueAuthoringFollowUp as { pending: unknown[] }).pending
      ).toHaveLength(1);

      const listRes = await postGraphQL(
        httpUrl,
        { query: `query($t: ID!) { authoringFollowUps(threadId: $t) { activeMessageId pending { id text } } }`, variables: { t: threadId } },
        "valid-test-token"
      );
      expect(
        (listRes.json.data?.authoringFollowUps as { pending: Array<{ id: string; text: string }> }).pending[0]?.text
      ).toBe("Make it 3 mana");

      const rmRes = await postGraphQL(
        httpUrl,
        {
          query: `mutation($t: ID!, $id: ID!) { removeAuthoringFollowUp(threadId: $t, id: $id) { pending { id } } }`,
          variables: { t: threadId, id: followUpId },
        },
        "valid-test-token"
      );
      expect(
        (rmRes.json.data?.removeAuthoringFollowUp as { pending: unknown[] }).pending
      ).toHaveLength(0);

      // 5. Verify authoringConversation reports activeMessageId
      const convRes = await postGraphQL(
        httpUrl,
        {
          query: `query($t: ID!) { authoringConversation(threadId: $t) { threadId activeMessageId messagesJson } }`,
          variables: { t: threadId },
        },
        "valid-test-token"
      );
      expect(convRes.json.errors).toBeUndefined();
      expect(
        (convRes.json.data?.authoringConversation as { activeMessageId: string }).activeMessageId
      ).toBe(assistantMsgId);

      // Stream mocked LLM chunks into ChatRun asynchronously while a real graphql-ws client subscribes
      const mockStream = new ReadableStream<UIMessageChunk>({
        async start(controller) {
          controller.enqueue({ type: "start" } as UIMessageChunk);
          controller.enqueue({ type: "text-start", id: "txt-1" } as UIMessageChunk);
          controller.enqueue({ type: "text-delta", id: "txt-1", delta: "Forged Brass Owl!" } as UIMessageChunk);
          controller.enqueue({ type: "text-end", id: "txt-1" } as UIMessageChunk);
          controller.enqueue({ type: "finish" } as UIMessageChunk);
          controller.close();
        },
      });

      const receivedChunks: Array<{ sequence: number; chunk: Record<string, unknown> }> = [];
      const wsClient = createClient({
        url: wsUrl,
        webSocketImpl: WebSocket,
        connectionParams: { Authorization: "Bearer valid-test-token" },
      });

      const subDone = new Promise<void>((resolve, reject) => {
        wsClient.subscribe(
          {
            query: `subscription($t: ID!, $m: ID!) {
              authoringChatStream(threadId: $t, messageId: $m) { sequence chunkJson }
            }`,
            variables: { t: threadId, m: assistantMsgId },
          },
          {
            next: (payload) => {
              const item = (payload.data as { authoringChatStream?: { sequence: number; chunkJson: string } })
                ?.authoringChatStream;
              if (item) {
                receivedChunks.push({ sequence: item.sequence, chunk: JSON.parse(item.chunkJson) });
              }
            },
            error: reject,
            complete: () => resolve(),
          }
        );
      });

      await run.consume(mockStream);
      await fakeDataClient.upsertChatMessage();
      await run.finish();
      await subDone;
      await wsClient.dispose();

      expect(receivedChunks.length).toBeGreaterThanOrEqual(4);
      expect(
        receivedChunks.some(
          (c) => c.chunk.type === "text-delta" && c.chunk.delta === "Forged Brass Owl!"
        )
      ).toBe(true);

      // 6. Verify stopAuthoringChatRun aborts an active run
      const run2 = await ChatRun.claim({
        threadId,
        messageId: assistantMsgId,
        projectId: "proj-1",
        gqlClient: fakeDataClient as never,
      });
      const stopRes = await postGraphQL(
        httpUrl,
        {
          query: `mutation($t: ID!) { stopAuthoringChatRun(threadId: $t) }`,
          variables: { t: threadId },
        },
        "valid-test-token"
      );
      expect(stopRes.json.data?.stopAuthoringChatRun).toBe(true);
      await run2.finish();

      // 7. End-to-end Apollo Client (HttpLink + GraphQLWsLink + InMemoryCache + TypedDocumentNodes)
      const tokenRef = { current: "valid-test-token" as string | null };
      const { client: apolloClient, dispose: disposeApollo } = createApolloClientWithDispose(
        tokenRef,
        {
          httpUri: httpUrl,
          wsUri: wsUrl,
          webSocketImpl: WebSocket,
        }
      );
      try {
        // 7a. Query populates normalized InMemoryCache keyed by AuthoringConversationState:<threadId>
        const convResult = await apolloClient.query({
          query: AuthoringConversationDocument,
          variables: { threadId },
          fetchPolicy: "network-only",
        });
        expect(convResult.data?.authoringConversation.threadId).toBe(threadId);
        const cachedConv = apolloClient.readQuery({
          query: AuthoringConversationDocument,
          variables: { threadId },
        });
        expect(cachedConv?.authoringConversation.threadId).toBe(threadId);
        expect(
          apolloClient.cache.identify({
            __typename: "AuthoringConversationState",
            threadId,
          })
        ).toBe(`AuthoringConversationState:${JSON.stringify({ threadId })}`);

        // 7b. Typed follow-up mutations + cache updates
        const enqFollowUp = await apolloClient.mutate({
          mutation: EnqueueAuthoringFollowUpDocument,
          variables: {
            input: { threadId, id: "apollo-f1", mode: "queue", text: "Apollo cached follow-up" },
          },
          update(cache, { data }) {
            if (!data?.enqueueAuthoringFollowUp) return;
            cache.writeQuery({
              query: AuthoringFollowUpsDocument,
              variables: { threadId },
              data: { authoringFollowUps: data.enqueueAuthoringFollowUp },
            });
          },
        });
        expect(enqFollowUp.data?.enqueueAuthoringFollowUp.pending).toHaveLength(1);
        const cachedQueue = apolloClient.readQuery({
          query: AuthoringFollowUpsDocument,
          variables: { threadId },
        });
        expect(cachedQueue?.authoringFollowUps.pending[0]?.text).toBe("Apollo cached follow-up");
        await apolloClient.mutate({
          mutation: RemoveAuthoringFollowUpDocument,
          variables: { threadId, id: "apollo-f1" },
        });

        // 7c. GraphQLAuthoringChatTransport over Apollo Client (mutation + GraphQLWsLink subscription)
        const storage = activeResponseStorage();
        const transport = new GraphQLAuthoringChatTransport({
          client: apolloClient,
          projectId: "proj-1",
          threadId,
          storage,
        });
        const transportStream = await transport.sendMessages({
          trigger: "submit-message",
          chatId: threadId,
          messageId: undefined,
          messages: [{ id: "u-gql", role: "user", parts: [{ type: "text", text: "Hi GraphQL" }] } as UIMessage],
          abortSignal: undefined,
        });
        const transportChunks: UIMessageChunk[] = [];
        const reader = transportStream.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          transportChunks.push(value);
        }
        expect(
          transportChunks.some((c) => c.type === "text-delta" && c.delta === "Pure GraphQL stream!")
        ).toBe(true);
        expect(storage.getStreamId()).toBeNull();

        // 7d. stopResponse over Apollo Client
        const run3 = await ChatRun.claim({
          threadId,
          messageId: assistantMsgId,
          projectId: "proj-1",
          gqlClient: fakeDataClient as never,
        });
        expect(await stopResponse(apolloClient, threadId, 2)).toBe(true);
        await run3.finish();
      } finally {
        disposeApollo();
      }

      // 8. Large (>3 MB) thread payloads must succeed through GraphQL HTTP without Payload too large
      const largeRes = await postGraphQL(
        httpUrl,
        {
          query: `mutation($input: SendAuthoringChatMessageInput!) {
            sendAuthoringChatMessage(input: $input) { threadId messageId }
          }`,
          variables: {
            input: {
              projectId: "proj-1",
              threadId,
              messagesJson: JSON.stringify([
                { id: "u-large", role: "user", parts: [{ type: "text", text: "x".repeat(3_200_000) }] },
              ]),
            },
          },
        },
        "valid-test-token"
      );
      expect(largeRes.status).toBe(200);
      expect(largeRes.json.errors).toBeUndefined();
      expect((largeRes.json.data?.sendAuthoringChatMessage as { messageId: string }).messageId).toBe(assistantMsgId);
    } finally {
      await dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("compactSavedPartsForWire strips duplicate base64Data, unrelated cardsMap entries, and historical webglCommands", () => {
    const compacted = compactSavedPartsForWire([
      {
        type: "tool-result",
        toolCallId: "tc-1",
        toolName: "patch_project_state",
        output: {
          updatedCardKeys: ["card_a"],
          cardsMap: {
            card_a: { cardDesc: { name: "Card A" } },
            card_b: { cardDesc: { name: "Unrelated B" } },
            card_c: { cardDesc: { name: "Unrelated C" } },
          },
          webglCommands: [{ action: "upsert_draft_cards", cards: ["big"] }],
          media: [
            { kind: "vfx_preview", url: "/api/authoring/uploads?id=1", base64Data: "A".repeat(100_000) },
            { kind: "card_render", base64Data: "KEEP_ME_NO_URL" },
          ],
        },
      } as never,
    ]);
    const out = (compacted[0] as { output: Record<string, unknown> }).output;
    expect(out.webglCommands).toBeUndefined();
    expect(Object.keys(out.cardsMap as Record<string, unknown>)).toEqual(["card_a"]);
    const media = out.media as Array<Record<string, unknown>>;
    expect(media[0].url).toBe("/api/authoring/uploads?id=1");
    expect(media[0].base64Data).toBeUndefined();
    expect(media[1].base64Data).toBe("KEEP_ME_NO_URL");
  });

  test("authoring-agent.schema.graphql stays in exact sync with createAuthoringAgentGraphQLSchema()", () => {
    const schemaPath = path.resolve(
      __dirname,
      "../../../../spellsource-graphql/authoring-agent.schema.graphql"
    );
    const committedSdl = fs.readFileSync(schemaPath, "utf8").trim();
    const liveSdl = printSchema(createAuthoringAgentGraphQLSchema()).trim();
    expect(committedSdl).toBe(liveSdl);
  });

  test("hot-reloads getSpellsourceMastra() singleton live when ConfigMap skills or system prompt change", async () => {
    const skillsDir = path.join(tmpRoot, "skills");
    const cfgDir = path.join(tmpRoot, "config");
    fs.mkdirSync(skillsDir, { recursive: true });
    fs.mkdirSync(cfgDir, { recursive: true });

    fs.writeFileSync(
      path.join(skillsDir, "spellsource-art__SKILL.md"),
      "---\nname: spellsource-art\ndescription: Mastra Hot V1\n---\n# Mastra V1\n"
    );
    fs.writeFileSync(path.join(cfgDir, "system-prompt.md"), "System Prompt V1");

    process.env.AUTHORING_SKILLS_DIR = skillsDir;
    process.env.AUTHORING_CONFIG_DIR = cfgDir;
    process.env.OPENAI_API_KEY = "sk-test-mastra";

    const bundle1 = await getSpellsourceMastra();
    const bundle1Again = await getSpellsourceMastra();
    expect(bundle1Again).toBe(bundle1);

    // Patch both ConfigMaps at runtime without restarting the process
    fs.writeFileSync(
      path.join(skillsDir, "spellsource-art__SKILL.md"),
      "---\nname: spellsource-art\ndescription: Mastra Hot V2\n---\n# Mastra V2\n"
    );
    fs.writeFileSync(path.join(cfgDir, "system-prompt.md"), "System Prompt V2");

    const bundle2 = await getSpellsourceMastra();
    expect(bundle2).not.toBe(bundle1);
  });
});
