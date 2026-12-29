import http from "node:http";
import type { UIMessageChunk } from "ai";
import chatQueueMod from "../../src/server/authoring/chat-queue";
import chatRunsMod from "../../src/server/authoring/chat-runs";
import subgraphMod from "../../src/server/authoring/graphql-subgraph";
import fgaMod from "../../src/server/authoring/openfga-client";
import sharingMod from "../../src/server/authoring/sharing-service";
import type { AuthoringChatMessageRecord } from "../../src/server/authoring/graphql-data-client";
import type { AuthoringStreamEventRecord } from "../../src/lib/authoring-types";

const { ChatQueue } = chatQueueMod;
const { ChatRun, activeMessageId, followRun, loadConversation, stopActiveRun } = chatRunsMod;
const {
  createAuthoringAgentGraphQLSchema,
  createAuthoringGraphQLHttpHandler,
  createAuthoringGraphQLWsServer,
} = subgraphMod;
const { InMemoryOpenFgaClient } = fgaMod;
const { AuthoringSharingService } = sharingMod;

const PORT = Number(process.env.SHARING_TEST_BACKEND_PORT || 3206);

const USERS = [
  { sub: "owner-a", username: "alice", displayName: "Alice Designer", token: "tok-owner-a" },
  { sub: "editor-b", username: "bob", displayName: "Bob Collaborator", token: "tok-editor-b" },
  { sub: "viewer-c", username: "carol", displayName: "Carol Reviewer", token: "tok-viewer-c" },
];
const TOKEN_TO_SUB: Record<string, string> = Object.fromEntries(USERS.map((u) => [u.token, u.sub]));

const fga = new InMemoryOpenFgaClient();
const sharing = new AuthoringSharingService(fga);
let projectId = "proj-e2e-soundstage";
let threadId = "thread-e2e-soundstage";
let rows: AuthoringChatMessageRecord[] = [];
let streamEvents: AuthoringStreamEventRecord[] = [];
let runCount = 0;
let activeRun: ChatRun | null = null;
let activeModelController: ReadableStreamDefaultController<UIMessageChunk> | null = null;

async function resetState(opts?: {
  projectId?: string;
  threadId?: string;
  title?: string;
  initialMessages?: AuthoringChatMessageRecord[];
  skipOwnershipSeed?: boolean;
}) {
  fga.clear();
  for (const u of USERS) sharing.registerProfile(u.sub, u.username, u.displayName);
  projectId = opts?.projectId ?? "proj-e2e-soundstage";
  threadId = opts?.threadId ?? "thread-e2e-soundstage";
  if (!opts?.skipOwnershipSeed) {
    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: "owner-a",
      title: opts?.title ?? "Soundstage 12 Workshop",
    });
  }
  rows = (opts?.initialMessages ?? []).map((m) => ({ ...m }));
  streamEvents = [];
  runCount = 0;
  activeRun = null;
  activeModelController = null;
}

const dataClient = {
  canReadThread: async () => true,
  appendStreamEvents: async (added: AuthoringStreamEventRecord[]) => {
    streamEvents.push(...added);
    return true;
  },
  getStreamEvents: async (_tid: string, after = 0, msgId?: string) =>
    streamEvents.filter((e) => e.seq > after && (!msgId || e.messageId === msgId)),
  getThreadMessages: async () => rows.map((r) => ({ ...r })),
  upsertChatMessage: async (row: AuthoringChatMessageRecord) => {
    const idx = rows.findIndex((r) => r.id === row.id);
    if (idx < 0) rows.push({ ...row });
    else rows[idx] = { ...row };
    return row;
  },
};

function buildSchema() {
  return createAuthoringAgentGraphQLSchema({
    sharingService: sharing,
    createDataClient: () => dataClient as never,
    createQueue: (tid, sub) => new ChatQueue(tid, sub),
    loadConversationFn: (client, tid, msgs) => loadConversation(client as never, tid, msgs),
    followRunFn: (client, tid, msgId, signal) => followRun(client as never, tid, msgId, signal),
    stopActiveRunFn: (tid, canStop) => stopActiveRun(tid, canStop),
    activeMessageIdFn: (tid) => activeMessageId(tid),
    launchChatTurnFn: async (params) => {
      runCount++;
      const now = new Date().toISOString();
      const lastInput = params.messages[params.messages.length - 1] as {
        parts?: Array<{ type?: string; text?: string }>;
        content?: string;
      };
      const userText =
        lastInput?.parts
          ?.filter((p) => p?.type === "text" && typeof p.text === "string")
          .map((p) => p.text)
          .join("\n") ||
        (typeof lastInput?.content === "string" ? lastInput.content : "Hello");

      const userRow: AuthoringChatMessageRecord = {
        id: `user-msg-${runCount}`,
        threadId,
        projectId,
        authorSub: params.auth.userSub,
        role: "user",
        partsJson: [{ type: "text", text: userText }],
        status: "COMPLETE",
        createdAt: now,
      };
      const assistantRow: AuthoringChatMessageRecord = {
        id: `asst-msg-${runCount}`,
        threadId,
        projectId,
        authorSub: params.auth.userSub,
        role: "assistant",
        partsJson: [],
        status: "STREAMING",
        createdAt: new Date(Date.now() + 5).toISOString(),
      };
      await dataClient.upsertChatMessage(userRow);
      await dataClient.upsertChatMessage(assistantRow);

      const run = await ChatRun.claim({
        threadId,
        projectId,
        messageId: assistantRow.id,
        gqlClient: dataClient as never,
      });
      activeRun = run;

      const stream = new ReadableStream<UIMessageChunk>({
        start(controller) {
          activeModelController = controller;
        },
      });
      void run.consume(stream).then(async (status) => {
        await dataClient.upsertChatMessage({
          ...assistantRow,
          partsJson: run.savedParts() as never,
          status,
        });
        await run.finish();
        sharing.setActiveRunOwner(threadId, null);
        sharing.publishThreadEvent({
          type: "RUN_FINISHED",
          threadId,
          actorSub: params.auth.userSub,
          messageId: assistantRow.id,
          timestamp: new Date().toISOString(),
        });
      });

      return { threadId, messageId: assistantRow.id };
    },
    deleteOrRewindMessagesFn: async ({ messageId, rewind }) => {
      const idx = rows.findIndex((r) => r.id === messageId);
      if (idx < 0) return [];
      const removed = rewind ? rows.slice(idx).map((r) => r.id) : [messageId];
      rows = rows.filter((r) => !removed.includes(r.id));
      return removed;
    },
  });
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

async function main() {
  await resetState();
  const schema = buildSchema();
  const resolveAuth = async (req: http.IncomingMessage, connectionParams?: Record<string, unknown>) => {
    const raw =
      (typeof req.headers.authorization === "string" && req.headers.authorization) ||
      String(connectionParams?.Authorization ?? connectionParams?.authorization ?? "");
    const token = raw.startsWith("Bearer ") ? raw.slice(7).trim() : raw.trim();
    const userSub = TOKEN_TO_SUB[token];
    return userSub ? { userSub, accessToken: token } : null;
  };

  const httpHandler = createAuthoringGraphQLHttpHandler(schema, resolveAuth);
  const ws = createAuthoringGraphQLWsServer(schema, resolveAuth);

  const server = http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
    if (url.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === "/__test/reset" && req.method === "POST") {
      const body = await readJson(req);
      await resetState(body as Parameters<typeof resetState>[0]);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === "/__test/status") {
      const pending = await new ChatQueue(threadId).list();
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ runCount, pending, messageCount: rows.length }));
      return;
    }
    if (url.pathname === "/__test/say" && req.method === "POST") {
      const body = await readJson(req);
      const chunks = (body.chunks ?? []) as UIMessageChunk[];
      for (const c of chunks) activeModelController?.enqueue(c);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === "/__test/step-steers" && req.method === "POST") {
      const delivered = activeRun
        ? await new ChatQueue(threadId).takeSteers(activeRun.messageId)
        : [];
      for (const item of delivered) {
        activeRun?.append({ type: "data-followUp", data: item });
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ delivered }));
      return;
    }
    if (url.pathname === "/__test/end-turn" && req.method === "POST") {
      activeModelController?.enqueue({ type: "finish" });
      activeModelController?.close();
      activeModelController = null;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === "/__test/fail-turn" && req.method === "POST") {
      const body = await readJson(req);
      const errorText = String(body.errorText ?? "The response failed before it finished.");
      activeModelController?.enqueue({ type: "error", errorText } as UIMessageChunk);
      activeModelController?.close();
      activeModelController = null;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      return;
    }
    void httpHandler(req, res);
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url || "/", `http://127.0.0.1:${PORT}`).pathname;
    if (pathname === "/subscriptions" || pathname === "/graphql") {
      ws.wss.handleUpgrade(req, socket, head, (client) => {
        ws.wss.emit("connection", client, req);
      });
    } else {
      socket.destroy();
    }
  });

  server.listen(PORT, "127.0.0.1", () => {
    console.log(`[sharing-test-backend] listening on http://127.0.0.1:${PORT}`);
  });
}

void main();
