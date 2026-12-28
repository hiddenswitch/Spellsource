import type { IncomingMessage, ServerResponse } from "node:http";
import {
  GraphQLBoolean,
  GraphQLID,
  GraphQLInputObjectType,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  execute,
  parse,
  subscribe,
  validate,
  type DocumentNode,
} from "graphql";
import { useServer } from "graphql-ws/use/ws";
import { WebSocketServer } from "ws";
import { ChatQueue } from "./chat-queue";
import {
  activeMessageId,
  followRun,
  loadConversation,
  stopActiveRun,
} from "./chat-runs";
import { launchAuthoringChatTurn, type LaunchAuthoringChatParams } from "./chat-launcher";
import { AuthoringGraphQLDataClient } from "./graphql-data-client";
import { getAuthoringModelRegistry } from "./model-registry";
import {
  resolveAuthoringCallerAuth,
  type ResolvedAuthoringAuth,
} from "./request-auth";
import {
  computeDirectoryFingerprint,
  resolveAuthoringConfigDir,
  resolveAuthoringSkillsOverlayDir,
} from "./runtime-config";
import { listSpellsourceSkillsCatalog } from "../mastra/skills-catalog";

const DRAINING_SYMBOL = Symbol.for("spellsource.draining");
const ACTIVE_RUNS_SYMBOL = Symbol.for("spellsource.activeChatRuns");

export interface AuthoringGraphQLContext {
  auth: ResolvedAuthoringAuth | null;
}

export interface AuthoringSubgraphDeps {
  createDataClient?: (auth: ResolvedAuthoringAuth) => Pick<
    AuthoringGraphQLDataClient,
    "canReadThread" | "getThreadMessages" | "upsertChatMessage"
  >;
  createQueue?: (threadId: string, userSub: string) => Pick<ChatQueue, "add" | "remove" | "list">;
  loadConversationFn?: typeof loadConversation;
  followRunFn?: typeof followRun;
  stopActiveRunFn?: typeof stopActiveRun;
  activeMessageIdFn?: typeof activeMessageId;
  launchChatTurnFn?: (params: LaunchAuthoringChatParams) => Promise<{ threadId: string; messageId: string }>;
}

function requireAuth(ctx: AuthoringGraphQLContext): ResolvedAuthoringAuth {
  if (!ctx.auth?.userSub) {
    throw new Error("UNAUTHENTICATED: Bearer token or session required.");
  }
  return ctx.auth;
}

export function isIntrospectionOnlyDocument(document: DocumentNode): boolean {
  let hasOperation = false;
  for (const def of document.definitions) {
    if (def.kind !== "OperationDefinition") continue;
    hasOperation = true;
    if (def.operation !== "query") return false;
    for (const sel of def.selectionSet.selections) {
      if (sel.kind !== "Field" || !sel.name.value.startsWith("__")) {
        return false;
      }
    }
  }
  return hasOperation;
}

export function createAuthoringAgentGraphQLSchema(deps: AuthoringSubgraphDeps = {}): GraphQLSchema {
  const createDataClient =
    deps.createDataClient ??
    ((auth: ResolvedAuthoringAuth) =>
      new AuthoringGraphQLDataClient({
        userSub: auth.userSub,
        accessToken: auth.accessToken,
      }));
  const createQueue =
    deps.createQueue ?? ((threadId: string, userSub: string) => new ChatQueue(threadId, userSub));
  const loadConv = deps.loadConversationFn ?? loadConversation;
  const follow = deps.followRunFn ?? followRun;
  const stopRun = deps.stopActiveRunFn ?? stopActiveRun;
  const getActiveId = deps.activeMessageIdFn ?? activeMessageId;
  const launchChatTurn = deps.launchChatTurnFn ?? launchAuthoringChatTurn;

  const AuthoringFollowUpType = new GraphQLObjectType({
    name: "AuthoringFollowUp",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      mode: { type: new GraphQLNonNull(GraphQLString) },
      text: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringFollowUpQueueType = new GraphQLObjectType({
    name: "AuthoringFollowUpQueue",
    fields: {
      activeMessageId: { type: GraphQLID },
      pending: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringFollowUpType))) },
    },
  });

  const AuthoringConversationStateType = new GraphQLObjectType({
    name: "AuthoringConversationState",
    fields: {
      threadId: { type: new GraphQLNonNull(GraphQLID) },
      activeMessageId: { type: GraphQLID },
      messagesJson: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringModelInfoType = new GraphQLObjectType({
    name: "AuthoringModelInfo",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      label: { type: new GraphQLNonNull(GraphQLString) },
      provider: { type: new GraphQLNonNull(GraphQLString) },
      modelId: { type: new GraphQLNonNull(GraphQLString) },
      contextTokens: { type: new GraphQLNonNull(GraphQLInt) },
      selfHosted: { type: new GraphQLNonNull(GraphQLBoolean) },
    },
  });

  const AuthoringAgentStatusType = new GraphQLObjectType({
    name: "AuthoringAgentStatus",
    fields: {
      activeRuns: { type: new GraphQLNonNull(GraphQLInt) },
      draining: { type: new GraphQLNonNull(GraphQLBoolean) },
      skillsFingerprint: { type: new GraphQLNonNull(GraphQLString) },
      configFingerprint: { type: new GraphQLNonNull(GraphQLString) },
      skillNames: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(GraphQLString))) },
      models: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringModelInfoType))) },
    },
  });

  const AuthoringChatChunkType = new GraphQLObjectType({
    name: "AuthoringChatChunk",
    fields: {
      sequence: { type: new GraphQLNonNull(GraphQLInt) },
      chunkJson: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringChatRunStartedType = new GraphQLObjectType({
    name: "AuthoringChatRunStarted",
    fields: {
      threadId: { type: new GraphQLNonNull(GraphQLID) },
      messageId: { type: new GraphQLNonNull(GraphQLID) },
    },
  });

  const SendAuthoringChatMessageInput = new GraphQLInputObjectType({
    name: "SendAuthoringChatMessageInput",
    fields: {
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: GraphQLID },
      dimetricView: { type: GraphQLBoolean },
      messagesJson: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const EnqueueAuthoringFollowUpInput = new GraphQLInputObjectType({
    name: "EnqueueAuthoringFollowUpInput",
    fields: {
      threadId: { type: new GraphQLNonNull(GraphQLID) },
      id: { type: new GraphQLNonNull(GraphQLID) },
      messageId: { type: GraphQLID },
      text: { type: new GraphQLNonNull(GraphQLString) },
      mode: { type: GraphQLString },
    },
  });

  const QueryType = new GraphQLObjectType<unknown, AuthoringGraphQLContext>({
    name: "Query",
    fields: {
      authoringConversation: {
        type: new GraphQLNonNull(AuthoringConversationStateType),
        args: { threadId: { type: new GraphQLNonNull(GraphQLID) } },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const client = createDataClient(auth);
          if (!(await client.canReadThread(args.threadId))) {
            throw new Error("NOT_FOUND: Thread not found.");
          }
          const rows = await client.getThreadMessages(args.threadId);
          const conv = await loadConv(
            client as unknown as AuthoringGraphQLDataClient,
            args.threadId,
            rows
          );
          return {
            threadId: args.threadId,
            activeMessageId: conv.active?.messageId ?? null,
            messagesJson: JSON.stringify(conv.messages),
          };
        },
      },
      authoringFollowUps: {
        type: new GraphQLNonNull(AuthoringFollowUpQueueType),
        args: { threadId: { type: new GraphQLNonNull(GraphQLID) } },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const client = createDataClient(auth);
          if (!(await client.canReadThread(args.threadId))) {
            throw new Error("NOT_FOUND: Thread not found.");
          }
          const queue = createQueue(args.threadId, auth.userSub);
          return {
            activeMessageId: (await getActiveId(args.threadId)) ?? null,
            pending: await queue.list(),
          };
        },
      },
      authoringAgentStatus: {
        type: new GraphQLNonNull(AuthoringAgentStatusType),
        resolve: async (_root, _args, ctx) => {
          requireAuth(ctx);
          const g = globalThis as Record<symbol, unknown>;
          const draining = Boolean(g[DRAINING_SYMBOL]);
          const activeRunsSet = g[ACTIVE_RUNS_SYMBOL];
          return {
            activeRuns: activeRunsSet instanceof Set ? activeRunsSet.size : 0,
            draining,
            skillsFingerprint: computeDirectoryFingerprint(resolveAuthoringSkillsOverlayDir()),
            configFingerprint: computeDirectoryFingerprint(resolveAuthoringConfigDir()),
            skillNames: listSpellsourceSkillsCatalog().map((s) => s.name),
            models: getAuthoringModelRegistry().listPublicModels(),
          };
        },
      },
    },
  });

  const MutationType = new GraphQLObjectType<unknown, AuthoringGraphQLContext>({
    name: "Mutation",
    fields: {
      sendAuthoringChatMessage: {
        type: new GraphQLNonNull(AuthoringChatRunStartedType),
        args: { input: { type: new GraphQLNonNull(SendAuthoringChatMessageInput) } },
        resolve: async (_root, { input }, ctx) => {
          const auth = requireAuth(ctx);
          let messages: unknown;
          try {
            messages = JSON.parse(String(input.messagesJson ?? "[]"));
          } catch {
            throw new Error("BAD_REQUEST: messagesJson must be valid JSON.");
          }
          if (!Array.isArray(messages) || messages.length === 0) {
            throw new Error("BAD_REQUEST: messagesJson must be a non-empty array.");
          }
          const launched = await launchChatTurn({
            auth,
            projectId: String(input.projectId ?? ""),
            threadId: input.threadId ? String(input.threadId) : undefined,
            dimetricView: input.dimetricView === true,
            messages,
          });
          return {
            threadId: launched.threadId,
            messageId: launched.messageId,
          };
        },
      },
      enqueueAuthoringFollowUp: {
        type: new GraphQLNonNull(AuthoringFollowUpQueueType),
        args: { input: { type: new GraphQLNonNull(EnqueueAuthoringFollowUpInput) } },
        resolve: async (_root, { input }, ctx) => {
          const auth = requireAuth(ctx);
          const text = String(input.text ?? "").trim();
          if (!text || text.length > 16_000) {
            throw new Error("BAD_REQUEST: Follow-up text must be 1..16,000 characters.");
          }
          const mode: "steer" | "queue" = input.mode === "queue" ? "queue" : "steer";
          const client = createDataClient(auth);
          const queue = createQueue(input.threadId, auth.userSub);

          let targetMessageId = input.messageId ? String(input.messageId) : "";
          if (targetMessageId) {
            const row = (await client.getThreadMessages(input.threadId)).find(
              (r) => r.id === targetMessageId
            );
            if (!row || row.authorSub !== auth.userSub || row.role !== "assistant") {
              throw new Error("FORBIDDEN: You can only steer your own response.");
            }
          } else {
            if (!(await client.canReadThread(input.threadId))) {
              throw new Error("NOT_FOUND: Thread not found.");
            }
            const currentActiveId = await getActiveId(input.threadId);
            if (currentActiveId) {
              const row = (await client.getThreadMessages(input.threadId)).find(
                (r) => r.id === currentActiveId
              );
              if (row) {
                if (row.authorSub !== auth.userSub || row.role !== "assistant") {
                  throw new Error("FORBIDDEN: You can only steer your own response.");
                }
                targetMessageId = currentActiveId;
              }
            }
          }

          await queue.add(targetMessageId, { id: String(input.id), mode, text });
          return {
            activeMessageId: (await getActiveId(input.threadId)) ?? null,
            pending: await queue.list(),
          };
        },
      },
      removeAuthoringFollowUp: {
        type: new GraphQLNonNull(AuthoringFollowUpQueueType),
        args: {
          threadId: { type: new GraphQLNonNull(GraphQLID) },
          id: { type: new GraphQLNonNull(GraphQLID) },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const client = createDataClient(auth);
          if (!(await client.canReadThread(args.threadId))) {
            throw new Error("NOT_FOUND: Thread not found.");
          }
          const queue = createQueue(args.threadId, auth.userSub);
          await queue.remove(args.id);
          return {
            activeMessageId: (await getActiveId(args.threadId)) ?? null,
            pending: await queue.list(),
          };
        },
      },
      stopAuthoringChatRun: {
        type: new GraphQLNonNull(GraphQLBoolean),
        args: { threadId: { type: new GraphQLNonNull(GraphQLID) } },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const client = createDataClient(auth);
          return stopRun(args.threadId, async (active) => {
            const row = (await client.getThreadMessages(args.threadId)).find(
              (m) => m.id === active
            );
            return row?.authorSub === auth.userSub;
          });
        },
      },
    },
  });

  const SubscriptionType = new GraphQLObjectType<unknown, AuthoringGraphQLContext>({
    name: "Subscription",
    fields: {
      authoringChatStream: {
        type: new GraphQLNonNull(AuthoringChatChunkType),
        args: {
          threadId: { type: new GraphQLNonNull(GraphQLID) },
          messageId: { type: new GraphQLNonNull(GraphQLID) },
        },
        subscribe: async function* (_root, args, ctx) {
          const auth = requireAuth(ctx);
          const client = createDataClient(auth);
          if (!(await client.canReadThread(args.threadId))) {
            throw new Error("NOT_FOUND: Thread not found.");
          }
          const abort = new AbortController();
          const chunks = await follow(
            client as unknown as AuthoringGraphQLDataClient,
            args.threadId,
            args.messageId,
            abort.signal
          );
          if (!chunks) return;
          let sequence = 0;
          try {
            for await (const chunk of chunks) {
              sequence += 1;
              yield {
                authoringChatStream: {
                  sequence,
                  chunkJson: JSON.stringify(chunk),
                },
              };
            }
          } finally {
            abort.abort();
          }
        },
      },
    },
  });

  return new GraphQLSchema({
    query: QueryType,
    mutation: MutationType,
    subscription: SubscriptionType,
  });
}

export type AuthFromRequestFn = (
  req: IncomingMessage & { cookies?: Record<string, string> }
) => Promise<ResolvedAuthoringAuth | null>;

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export const defaultAuthFromRequest: AuthFromRequestFn = (req) => {
  const cookies =
    req.cookies && Object.keys(req.cookies).length > 0
      ? req.cookies
      : parseCookieHeader(typeof req.headers?.cookie === "string" ? req.headers.cookie : undefined);
  return resolveAuthoringCallerAuth(
    { headers: req.headers, cookies } as never,
    { allowBearerHeader: true }
  );
};

async function readJsonBody(req: IncomingMessage, maxBytes = 20 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("Payload too large");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}

export function createAuthoringGraphQLHttpHandler(
  schema: GraphQLSchema,
  resolveAuth: AuthFromRequestFn = defaultAuthFromRequest
) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json", allow: "POST" });
      res.end(JSON.stringify({ errors: [{ message: "Method not allowed; use POST /graphql" }] }));
      return;
    }

    let body: { query?: unknown; variables?: unknown; operationName?: unknown };
    try {
      body = (await readJsonBody(req)) as typeof body;
    } catch (err) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ errors: [{ message: (err as Error).message }] }));
      return;
    }

    if (typeof body?.query !== "string" || !body.query.trim()) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ errors: [{ message: "Missing GraphQL query string." }] }));
      return;
    }

    let document: DocumentNode;
    try {
      document = parse(body.query);
    } catch (err) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ errors: [{ message: (err as Error).message }] }));
      return;
    }

    const validationErrors = validate(schema, document);
    if (validationErrors.length > 0) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ errors: validationErrors }));
      return;
    }

    const auth = isIntrospectionOnlyDocument(document)
      ? null
      : await resolveAuth(req as IncomingMessage & { cookies?: Record<string, string> });
    const result = await execute({
      schema,
      document,
      variableValues: (body.variables && typeof body.variables === "object"
        ? body.variables
        : undefined) as Record<string, unknown> | undefined,
      operationName: typeof body.operationName === "string" ? body.operationName : undefined,
      contextValue: { auth } satisfies AuthoringGraphQLContext,
    });

    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
    });
    res.end(JSON.stringify(result));
  };
}

export function createAuthoringGraphQLWsServer(
  schema: GraphQLSchema,
  resolveAuth: AuthFromRequestFn = defaultAuthFromRequest
): { wss: WebSocketServer; dispose: () => Promise<void> } {
  const wss = new WebSocketServer({ noServer: true });
  const serverCleanup = useServer(
    {
      schema,
      execute,
      subscribe,
      context: async (ctx: {
        connectionParams?: Record<string, unknown>;
        extra?: { request?: IncomingMessage };
      }): Promise<AuthoringGraphQLContext> => {
        const params = ctx.connectionParams;
        const authParam =
          (typeof params?.Authorization === "string" && params.Authorization) ||
          (typeof params?.authorization === "string" && params.authorization) ||
          (typeof params?.token === "string" && `Bearer ${params.token}`) ||
          "";
        const headers: IncomingMessage["headers"] = {
          ...ctx.extra?.request?.headers,
          ...(authParam ? { authorization: authParam } : {}),
        };
        const auth = await resolveAuth({ headers } as IncomingMessage & { cookies?: Record<string, string> });
        return { auth };
      },
    },
    wss
  );

  return {
    wss,
    dispose: async () => {
      for (const client of wss.clients) client.close(1012, "service restart");
      await serverCleanup.dispose();
    },
  };
}
