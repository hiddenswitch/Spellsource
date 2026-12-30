import { EventEmitter } from "node:events";
import http from "node:http";
import type { UIMessageChunk } from "ai";
import chatQueueMod from "../../src/server/authoring/chat-queue";
import chatRunsMod from "../../src/server/authoring/chat-runs";
import subgraphMod from "../../src/server/authoring/graphql-subgraph";
import fgaMod from "../../src/server/authoring/openfga-client";
import sharingMod, {
  type AuthoringParticipantProfile,
  type AuthoringShareLinkRecord,
  type AuthoringThreadBroadcastEvent,
  type ResolvedSharedBundleRecord,
  type SharingEventBus,
  type SharingPersistenceAdapter,
} from "../../src/server/authoring/sharing-service";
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
const { AuthoringSharingService, buildParticipantProfile } = sharingMod;

const PORT = Number(process.env.SHARING_TEST_BACKEND_PORT || 3206);

const USERS = [
  { sub: "owner-a", username: "alice", displayName: "Alice Designer", token: "tok-owner-a" },
  { sub: "editor-b", username: "bob", displayName: "Bob Collaborator", token: "tok-editor-b" },
  { sub: "viewer-c", username: "carol", displayName: "Carol Reviewer", token: "tok-viewer-c" },
];
const TOKEN_TO_SUB: Record<string, string> = Object.fromEntries(USERS.map((u) => [u.token, u.sub]));

// Shared durable backing store (models PostgreSQL + OpenFGA + Redis Pub/Sub across stateless pods).
// Replica A and Replica B each have their own isolated AuthoringSharingService instance with ZERO shared Maps!
const sharedFga = new InMemoryOpenFgaClient();
const pubsub = new EventEmitter();
pubsub.setMaxListeners(200);

let projectId = "proj-e2e-soundstage";
let threadId = "thread-e2e-soundstage";
let projectOwnerSub = "owner-a";
let threadTitle = "Soundstage 12 Workshop";
let rows: AuthoringChatMessageRecord[] = [];
let streamEvents: AuthoringStreamEventRecord[] = [];
let runCount = 0;
let activeRun: ChatRun | null = null;
let activeModelController: ReadableStreamDefaultController<UIMessageChunk> | null = null;

const dbShareLinks = new Map<string, AuthoringShareLinkRecord>();
const dbThreadMembers = new Map<string, { threadId: string; projectId: string; userSub: string; projectOwnerSub: string; role: "EDITOR" | "VIEWER" }>();
const dbActiveRunOwners = new Map<string, string>();

const sharedEventBus: SharingEventBus = {
  publish(tid, originId, event) {
    pubsub.emit(`evt:${tid}`, { originId, event });
  },
  subscribe(tid, originId, onEvent) {
    const handler = (payload: { originId: string; event: AuthoringThreadBroadcastEvent }) => {
      if (payload.originId !== originId) onEvent(payload.event);
    };
    pubsub.on(`evt:${tid}`, handler);
    return () => {
      pubsub.off(`evt:${tid}`, handler);
    };
  },
  setActiveRunOwner(tid, ownerSub) {
    if (ownerSub) dbActiveRunOwners.set(tid, ownerSub);
    else dbActiveRunOwners.delete(tid);
  },
  getActiveRunOwner(tid) {
    return dbActiveRunOwners.get(tid) ?? null;
  },
};

function profileForSub(userSub: string, role: "OWNER" | "EDITOR" | "VIEWER"): AuthoringParticipantProfile {
  const known = USERS.find((u) => u.sub === userSub);
  return buildParticipantProfile({
    userSub,
    username: known?.username ?? userSub,
    displayName: known?.displayName ?? userSub,
    role,
  });
}

function getDbParticipants(tid: string): AuthoringParticipantProfile[] {
  const out: AuthoringParticipantProfile[] = [profileForSub(projectOwnerSub, "OWNER")];
  for (const m of dbThreadMembers.values()) {
    if (m.threadId === tid && m.userSub !== projectOwnerSub) {
      out.push(profileForSub(m.userSub, m.role));
    }
  }
  return out;
}

const sharedPersistence: SharingPersistenceAdapter = {
  eventBus: sharedEventBus,
  async lookupCollaborator(query) {
    const q = query.trim().toLowerCase();
    const match = USERS.find((u) => u.sub.toLowerCase() === q || u.username.toLowerCase() === q);
    return match ? { userSub: match.sub, username: match.username, displayName: match.displayName } : null;
  },
  async getThreadSharingMeta(tid) {
    if (tid !== threadId) return null;
    return {
      threadId,
      projectId,
      ownerSub: projectOwnerSub,
      title: threadTitle,
      participants: getDbParticipants(tid),
    };
  },
  async getProjectOwnerSub(pid) {
    if (pid !== projectId) return null;
    return { ownerSub: projectOwnerSub, title: threadTitle };
  },
  async syncThreadMember(params) {
    dbThreadMembers.set(`${params.threadId}:${params.userSub}`, {
      threadId: params.threadId,
      projectId: params.projectId,
      userSub: params.userSub,
      projectOwnerSub: params.projectOwnerSub,
      role: params.role,
    });
  },
  async removeThreadMember(params) {
    dbThreadMembers.delete(`${params.threadId}:${params.userSub}`);
  },
  async listShareLinks(filter) {
    return [...dbShareLinks.values()].filter((l) => {
      if (filter?.projectId && l.projectId !== filter.projectId) return false;
      if (filter?.threadId && l.threadId !== filter.threadId) return false;
      return true;
    });
  },
  async createShareLink(record) {
    const copy = { ...record };
    dbShareLinks.set(copy.id, copy);
    return copy;
  },
  async updateShareLink(id, patch) {
    const cur = dbShareLinks.get(id);
    if (!cur) return false;
    dbShareLinks.set(id, {
      ...cur,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.role !== undefined ? { role: patch.role } : {}),
      ...(patch.requiresAuth !== undefined ? { requiresAuth: patch.requiresAuth } : {}),
      ...(patch.revokedAt !== undefined ? { revokedAt: patch.revokedAt } : {}),
    });
    return true;
  },
  async resolveSharedBundle(token, requestedTid, auth): Promise<ResolvedSharedBundleRecord | null> {
    const link = [...dbShareLinks.values()].find(
      (l) => l.token === token && !l.revokedAt && (!l.expiresAt || Date.parse(l.expiresAt) > Date.now())
    );
    if (!link) return null;
    if (link.scope === "THREAD" && requestedTid && link.threadId !== requestedTid) return null;
    const targetTid = requestedTid || link.threadId || threadId;
    const participants = getDbParticipants(targetTid);
    const requiresSignIn = Boolean(link.requiresAuth && !auth?.userSub);
    const threadObj = {
      id: targetTid,
      projectId: link.projectId,
      title: threadTitle,
      isArchived: false,
    };
    const projectObj = requiresSignIn
      ? null
      : {
          id: link.projectId,
          ownerSub: projectOwnerSub,
          title: threadTitle,
          scope: "SINGLE_CARD",
          headRevisionId: "rev-1",
          isShared: true,
          chatThread: threadObj,
          threads: [threadObj],
          headRevision: {
            id: "rev-1",
            projectId: link.projectId,
            revisionNumber: 1,
            cardsMap: {
              minion_clockwork_owl: {
                cardKey: "minion_clockwork_owl",
                cardDesc: {
                  name: "Clockwork Owl",
                  type: "MINION",
                  heroClass: "ANY",
                  rarity: "RARE",
                  baseManaCost: 3,
                  baseAttack: 2,
                  baseHp: 3,
                  description: "Opener: Draw a spell.",
                  collectible: true,
                  set: "CUSTOM",
                  fileFormatVersion: 1,
                },
              },
            },
          },
        };
    return {
      link: { ...link, participants },
      participants,
      requiresSignIn,
      project: projectObj,
      thread: requiresSignIn ? null : threadObj,
      messages: requiresSignIn ? [] : rows.filter((r) => r.threadId === targetTid).map((r) => ({ ...r })),
    };
  },
  async claimShareLinkMembership(token, auth) {
    if (!auth?.userSub) return null;
    const bundle = await this.resolveSharedBundle!(token, null, auth);
    if (!bundle) return null;
    if (auth.userSub !== projectOwnerSub && bundle.link.threadId) {
      dbThreadMembers.set(`${bundle.link.threadId}:${auth.userSub}`, {
        threadId: bundle.link.threadId,
        projectId: bundle.link.projectId,
        userSub: auth.userSub,
        projectOwnerSub,
        role: bundle.link.role,
      });
    }
    return {
      role: auth.userSub === projectOwnerSub ? "OWNER" : bundle.link.role,
      bundle,
    };
  },
  async listSharedWithMeThreads(auth) {
    if (!auth?.userSub) return [];
    return [...dbThreadMembers.values()]
      .filter((m) => m.userSub === auth.userSub)
      .map((m) => ({
        threadId: m.threadId,
        projectId: m.projectId,
        role: m.role,
        projectOwnerSub: m.projectOwnerSub,
        title: threadTitle,
      }));
  },
};

// Two completely independent AuthoringSharingService replicas (zero shared RAM inside AuthoringSharingService!)
let replicaA = new AuthoringSharingService(sharedFga, sharedPersistence);
let replicaB = new AuthoringSharingService(sharedFga, sharedPersistence);

async function resetState(opts?: {
  projectId?: string;
  threadId?: string;
  title?: string;
  initialMessages?: AuthoringChatMessageRecord[];
  skipOwnershipSeed?: boolean;
}) {
  sharedFga.clear();
  dbShareLinks.clear();
  dbThreadMembers.clear();
  dbActiveRunOwners.clear();
  projectId = opts?.projectId ?? "proj-e2e-soundstage";
  threadId = opts?.threadId ?? "thread-e2e-soundstage";
  projectOwnerSub = "owner-a";
  threadTitle = opts?.title ?? "Soundstage 12 Workshop";

  // Recreate fresh isolated service instances on every reset (simulating fresh pods!)
  replicaA = new AuthoringSharingService(sharedFga, sharedPersistence);
  replicaB = new AuthoringSharingService(sharedFga, sharedPersistence);
  for (const svc of [replicaA, replicaB]) {
    for (const u of USERS) svc.registerProfile(u.sub, u.username, u.displayName);
  }
  if (!opts?.skipOwnershipSeed) {
    // Register ownership ONLY on Replica A; Replica B must hydrate from persistence/OpenFGA!
    await replicaA.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: projectOwnerSub,
      title: threadTitle,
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
  deleteOrRewindMessages: async (_tid: string, messageId: string, rewind: boolean) => {
    const idx = rows.findIndex((r) => r.id === messageId);
    if (idx < 0) return [];
    const removed = rewind ? rows.slice(idx).map((r) => r.id) : [messageId];
    rows = rows.filter((r) => !removed.includes(r.id));
    return removed;
  },
};

function buildReplicaSchema(getReplica: () => InstanceType<typeof AuthoringSharingService>) {
  // Proxy delegates dynamically to the current replica instance across /__test/reset calls
  const proxySharing = new Proxy({} as InstanceType<typeof AuthoringSharingService>, {
    get(_target, prop) {
      const svc = getReplica();
      const val = (svc as unknown as Record<PropertyKey, unknown>)[prop];
      return typeof val === "function" ? val.bind(svc) : val;
    },
  });

  return createAuthoringAgentGraphQLSchema({
    sharingService: proxySharing,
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
        const svc = getReplica();
        svc.setActiveRunOwner(threadId, null);
        svc.publishThreadEvent({
          type: "RUN_FINISHED",
          threadId,
          actorSub: params.auth.userSub,
          messageId: assistantRow.id,
          timestamp: new Date().toISOString(),
        });
      });

      return { threadId, messageId: assistantRow.id };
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
  const resolveAuth = async (req: http.IncomingMessage, connectionParams?: Record<string, unknown>) => {
    const raw =
      (typeof req.headers.authorization === "string" && req.headers.authorization) ||
      String(connectionParams?.Authorization ?? connectionParams?.authorization ?? "");
    const token = raw.startsWith("Bearer ") ? raw.slice(7).trim() : raw.trim();
    const userSub = TOKEN_TO_SUB[token];
    return userSub ? { userSub, accessToken: token } : null;
  };

  const schemaA = buildReplicaSchema(() => replicaA);
  const schemaB = buildReplicaSchema(() => replicaB);
  const httpHandlers = [
    createAuthoringGraphQLHttpHandler(schemaA, resolveAuth),
    createAuthoringGraphQLHttpHandler(schemaB, resolveAuth),
  ];
  const wsServers = [
    createAuthoringGraphQLWsServer(schemaA, resolveAuth),
    createAuthoringGraphQLWsServer(schemaB, resolveAuth),
  ];
  let rrHttp = 0;
  let rrWs = 0;

  const server = http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, traceparent, tracestate, baggage");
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
    // Round-robin every GraphQL HTTP request across isolated Replica A and Replica B!
    const handler = httpHandlers[rrHttp++ % httpHandlers.length];
    void handler(req, res);
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url || "/", `http://127.0.0.1:${PORT}`).pathname;
    if (pathname === "/subscriptions" || pathname === "/graphql") {
      const targetWs = wsServers[rrWs++ % wsServers.length];
      targetWs.wss.handleUpgrade(req, socket, head, (client) => {
        targetWs.wss.emit("connection", client, req);
      });
    } else {
      socket.destroy();
    }
  });

  server.listen(PORT, "127.0.0.1", () => {
    console.log(`[sharing-test-backend] 2-replica load-balanced backend listening on http://127.0.0.1:${PORT}`);
  });
}

void main();
