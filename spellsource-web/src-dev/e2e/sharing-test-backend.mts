import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import type { UIMessageChunk } from "ai";
import artReviewMod from "../../src/server/authoring/art-review-service";
import chatQueueMod from "../../src/server/authoring/chat-queue";
import chatRunsMod from "../../src/server/authoring/chat-runs";
import subgraphMod from "../../src/server/authoring/graphql-subgraph";
import fgaMod from "../../src/server/authoring/openfga-client";
import sharingMod, {
  type AuthoringParticipantProfile,
  type AuthoringShareLinkRecord,
  type AuthoringThreadBroadcastEvent,
  type SharingEventBus,
  type SharingPersistenceAdapter,
} from "../../src/server/authoring/sharing-service";
import type { AuthoringChatMessageRecord } from "../../src/server/authoring/graphql-data-client";
import type { AuthoringStreamEventRecord } from "../../src/lib/authoring-types";

const { resetArtReviewMemoryStoresForTesting } = artReviewMod;
const { ChatQueue } = chatQueueMod;
const { ChatRun, activeMessageId, followRun, loadConversation, stopActiveRun } = chatRunsMod;
const {
  createAuthoringAgentGraphQLSchema,
  createAuthoringGraphQLHttpHandler,
  createAuthoringGraphQLWsServer,
} = subgraphMod;
const { InMemoryOpenFgaClient, isGuestUsername } = fgaMod;
const { AuthoringSharingService, buildParticipantProfile } = sharingMod;

const PORT = Number(process.env.SHARING_TEST_BACKEND_PORT || 3206);
const ISSUER = `http://127.0.0.1:${PORT}/realms/hiddenswitch`;

interface KnownActor {
  sub: string;
  username: string;
  displayName: string;
  token: string;
  isGuest: boolean;
}

const STATIC_USERS: KnownActor[] = [
  { sub: "owner-a", username: "alice", displayName: "Alice Designer", token: "tok-owner-a", isGuest: false },
  { sub: "editor-b", username: "bob", displayName: "Bob Collaborator", token: "tok-editor-b", isGuest: false },
  { sub: "viewer-c", username: "carol", displayName: "Carol Reviewer", token: "tok-viewer-c", isGuest: false },
];

const actorsByToken = new Map<string, KnownActor>();
const actorsBySub = new Map<string, KnownActor>();

function seedStaticActors() {
  actorsByToken.clear();
  actorsBySub.clear();
  for (const u of STATIC_USERS) {
    actorsByToken.set(u.token, u);
    actorsBySub.set(u.sub, u);
  }
}
seedStaticActors();

function mintGuestJwtActor(): KnownActor {
  const sub = randomUUID();
  const username = `guest_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: ISSUER,
      sub,
      preferred_username: username,
      aud: ["spellsource-web", "account"],
      exp,
    })
  ).toString("base64url");
  const token = `${header}.${payload}.e2e_sig`;
  const actor: KnownActor = {
    sub,
    username,
    displayName: username,
    token,
    isGuest: true,
  };
  actorsByToken.set(token, actor);
  actorsBySub.set(sub, actor);
  return actor;
}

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
let blackholeWsOutgoing = false;
let failNextFollowUpError = "";

const dbShareLinks = new Map<string, AuthoringShareLinkRecord>();
const dbThreadMembers = new Map<
  string,
  {
    threadId: string;
    projectId: string;
    userSub: string;
    projectOwnerSub: string;
    role: "EDITOR" | "VIEWER";
    viaInviteId: string | null;
  }
>();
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

function profileForSub(
  userSub: string,
  role: "OWNER" | "EDITOR" | "VIEWER",
  viaInviteId: string | null = null
): AuthoringParticipantProfile {
  const known = actorsBySub.get(userSub);
  return buildParticipantProfile({
    userSub,
    username: known?.username ?? userSub,
    displayName: known?.displayName ?? userSub,
    role,
    viaInviteId,
  });
}

function getDbParticipants(tid: string): AuthoringParticipantProfile[] {
  const out: AuthoringParticipantProfile[] = [profileForSub(projectOwnerSub, "OWNER", null)];
  for (const m of dbThreadMembers.values()) {
    const known = actorsBySub.get(m.userSub);
    if (m.threadId === tid && m.userSub !== projectOwnerSub && !(m.viaInviteId && known?.isGuest)) {
      out.push(profileForSub(m.userSub, m.role, m.viaInviteId));
    }
  }
  return out;
}

const sharedPersistence: SharingPersistenceAdapter = {
  eventBus: sharedEventBus,
  async lookupCollaborator(query) {
    const q = query.trim().toLowerCase();
    const match = STATIC_USERS.find(
      (u) => u.sub.toLowerCase() === q || u.username.toLowerCase() === q
    );
    return match
      ? { userSub: match.sub, username: match.username, displayName: match.displayName }
      : null;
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
      viaInviteId: null,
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
    const next = {
      ...cur,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.role !== undefined ? { role: patch.role } : {}),
      ...(patch.requiresAuth !== undefined ? { requiresAuth: patch.requiresAuth } : {}),
      ...(patch.revokedAt !== undefined ? { revokedAt: patch.revokedAt } : {}),
    };
    dbShareLinks.set(id, next);
    if (patch.revokedAt) {
      // Mirrors PostgreSQL V56 trg_cascade_revoked_authoring_invite trigger!
      for (const [key, m] of dbThreadMembers.entries()) {
        if (m.viaInviteId === id) {
          dbThreadMembers.delete(key);
        }
      }
    }
    return true;
  },
  async getInviteLanding(inviteId) {
    const link = dbShareLinks.get(inviteId);
    if (!link || link.revokedAt) return null;
    if (link.expiresAt && Date.parse(link.expiresAt) <= Date.now()) return null;
    const targetTid = link.threadId || threadId;
    return {
      ...link,
      participants: getDbParticipants(targetTid),
    };
  },
  async redeemInviteRow(inviteId, auth) {
    if (!auth?.userSub) return null;
    const link = await this.getInviteLanding!(inviteId, auth);
    if (!link) return null;
    const isGuest = Boolean(auth.isGuest) || isGuestUsername(auth.username);
    if ((link.requiresAuth || link.role === "EDITOR") && isGuest) {
      throw new Error("FORBIDDEN: Full Spellsource account required.");
    }
    const effectiveRole =
      auth.userSub === projectOwnerSub
        ? "OWNER"
        : link.role === "EDITOR" && !isGuest
        ? "EDITOR"
        : "VIEWER";
    if (auth.userSub !== projectOwnerSub && link.threadId) {
      const key = `${link.threadId}:${auth.userSub}`;
      const existing = dbThreadMembers.get(key);
      dbThreadMembers.set(key, {
        threadId: link.threadId,
        projectId: link.projectId,
        userSub: auth.userSub,
        projectOwnerSub,
        role:
          existing?.role === "EDITOR" || effectiveRole === "EDITOR" ? "EDITOR" : "VIEWER",
        viaInviteId: existing && existing.viaInviteId === null ? null : link.id,
      });
    }
    return { role: effectiveRole, isGuest };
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

let replicaA = new AuthoringSharingService(sharedFga, sharedPersistence);
let replicaB = new AuthoringSharingService(sharedFga, sharedPersistence);

interface StoredE2eThread {
  id: string;
  projectId: string;
  projectTitle: string;
  createdBySub: string;
  title: string;
  activeRevisionId: string | null;
  activeSessionId: string | null;
  generationContextJson: {
    nextSeriesIndex: number;
    badges: Record<string, Record<string, unknown>>;
  };
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

interface StoredE2eRevision {
  id: string;
  projectId: string;
  parentRevisionId: string | null;
  revisionNumber: number;
  authorSub: string;
  source: string;
  summary: string;
  cardsMap: Record<string, unknown>;
  testsMap: Record<string, string>;
  encounterSpec: null;
  validationStatus: string;
  createdAt: string;
}

const DEFAULT_CARDS_MAP: Record<string, unknown> = {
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
};

const dbThreads = new Map<string, StoredE2eThread>();
const extraThreadMessages = new Map<string, AuthoringChatMessageRecord[]>();
let dbHeadRevisionId = "rev-1";
let dbRevisions: StoredE2eRevision[] = [];

async function resetState(opts?: {
  projectId?: string;
  threadId?: string;
  title?: string;
  initialMessages?: AuthoringChatMessageRecord[];
  initialBadges?: Record<string, Record<string, unknown>>;
  initialCardsMap?: Record<string, unknown>;
  skipOwnershipSeed?: boolean;
}) {
  seedStaticActors();
  sharedFga.clear();
  dbShareLinks.clear();
  dbThreadMembers.clear();
  dbActiveRunOwners.clear();
  dbThreads.clear();
  extraThreadMessages.clear();
  projectId = opts?.projectId ?? "proj-e2e-soundstage";
  threadId = opts?.threadId ?? "thread-e2e-soundstage";
  projectOwnerSub = "owner-a";
  threadTitle = opts?.title ?? "Soundstage 12 Workshop";

  const nowIso = new Date().toISOString();
  dbHeadRevisionId = "rev-1";
  dbRevisions = [
    {
      id: "rev-1",
      projectId,
      parentRevisionId: null,
      revisionNumber: 1,
      authorSub: projectOwnerSub,
      source: "USER_EDIT",
      summary: "Initial Clockwork Owl card",
      cardsMap: JSON.parse(
        JSON.stringify(opts?.initialCardsMap ?? DEFAULT_CARDS_MAP)
      ) as Record<string, unknown>,
      testsMap: {},
      encounterSpec: null,
      validationStatus: "PASSED",
      createdAt: nowIso,
    },
  ];

  dbThreads.set(threadId, {
    id: threadId,
    projectId,
    projectTitle: threadTitle,
    createdBySub: projectOwnerSub,
    title: threadTitle,
    activeRevisionId: "rev-1",
    activeSessionId: null,
    generationContextJson: {
      nextSeriesIndex: Object.keys(opts?.initialBadges ?? {}).length + 1,
      badges: JSON.parse(JSON.stringify(opts?.initialBadges ?? {})) as Record<
        string,
        Record<string, unknown>
      >,
    },
    isArchived: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  replicaA = new AuthoringSharingService(sharedFga, sharedPersistence);
  replicaB = new AuthoringSharingService(sharedFga, sharedPersistence);
  for (const svc of [replicaA, replicaB]) {
    for (const u of STATIC_USERS) svc.registerProfile(u.sub, u.username, u.displayName);
  }
  if (!opts?.skipOwnershipSeed) {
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
  blackholeWsOutgoing = false;
  failNextFollowUpError = "";
}

function createScopedDataClient(actorSub = projectOwnerSub) {
  const getActiveThreadsForProject = (pid: string): StoredE2eThread[] =>
    [...dbThreads.values()]
      .filter((t) => t.projectId === pid && !t.isArchived)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return {
    canReadThread: async (tid?: string) => {
      if (tid === "thread-shared-1" && actorSub === "owner-a") return true;
      const targetPid = (tid && dbThreads.get(tid)?.projectId) || projectId;
      return canReadProjectInDb(actorSub, targetPid);
    },
    appendStreamEvents: async (added: AuthoringStreamEventRecord[]) => {
      streamEvents.push(...added);
      return true;
    },
    getStreamEvents: async (_tid: string, after = 0, msgId?: string) =>
      streamEvents.filter((e) => e.seq > after && (!msgId || e.messageId === msgId)),
    getThreadMessages: async (tid?: string) => {
      if (tid && tid !== threadId) {
        return (extraThreadMessages.get(tid) ?? []).map((r) => ({ ...r }));
      }
      return rows.map((r) => ({ ...r }));
    },
    upsertChatMessage: async (row: AuthoringChatMessageRecord) => {
      const targetList =
        row.threadId && row.threadId !== threadId
          ? extraThreadMessages.get(row.threadId) ?? []
          : rows;
      const idx = targetList.findIndex((r) => r.id === row.id);
      if (idx < 0) targetList.push({ ...row });
      else targetList[idx] = { ...row };
      if (row.threadId && row.threadId !== threadId) {
        extraThreadMessages.set(row.threadId, targetList);
      }
      return row;
    },
    deleteOrRewindMessages: async (_tid: string, messageId: string, rewind: boolean) => {
      const idx = rows.findIndex((r) => r.id === messageId);
      if (idx < 0) return [];
      const removed = rewind ? rows.slice(idx).map((r) => r.id) : [messageId];
      rows = rows.filter((r) => !removed.includes(r.id));
      return removed;
    },
    getProject: async (requestedPid: string) => {
      if (requestedPid === "proj-shared-1" && actorSub === "owner-a") {
        const nowIso = new Date().toISOString();
        const navThread = {
          id: "thread-shared-1",
          projectId: "proj-shared-1",
          projectTitle: "Nav E2E Project",
          createdBySub: "owner-a",
          title: "Nav E2E Project",
          activeRevisionId: "rev-nav-1",
          activeSessionId: null,
          generationContextJson: { nextSeriesIndex: 1, badges: {} },
          isArchived: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        const navRev = {
          id: "rev-nav-1",
          projectId: "proj-shared-1",
          parentRevisionId: null,
          revisionNumber: 1,
          authorSub: "owner-a",
          source: "USER_EDIT",
          summary: "Initial Nav fixture",
          cardsMap: DEFAULT_CARDS_MAP,
          testsMap: {},
          encounterSpec: null,
          validationStatus: "PASSED",
          createdAt: nowIso,
        };
        return {
          id: "proj-shared-1",
          ownerSub: "owner-a",
          slug: "proj-shared-1",
          title: "Nav E2E Project",
          scope: "SINGLE_CARD",
          headRevisionId: "rev-nav-1",
          headRevision: navRev,
          revisions: [navRev],
          chatThread: navThread,
          threads: [navThread],
          defaultStyleSheetArtHash: null,
          defaultPaletteHexes: [],
          isShared: false,
          sharedCardKey: null,
          isArchived: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
      }
      if (!canReadProjectInDb(actorSub, requestedPid)) return null;
      const activeThreads = getActiveThreadsForProject(projectId);
      const nowIso = new Date().toISOString();
      return {
        id: projectId,
        ownerSub: projectOwnerSub,
        slug: "soundstage-12",
        title: threadTitle,
        scope: "SINGLE_CARD",
        headRevisionId: dbHeadRevisionId,
        headRevision: dbRevisions[0],
        revisions: dbRevisions,
        chatThread: activeThreads[0],
        threads: activeThreads,
        defaultStyleSheetArtHash: null,
        defaultPaletteHexes: [],
        isShared: false,
        sharedCardKey: null,
        isArchived: false,
        createdAt: dbRevisions[dbRevisions.length - 1]?.createdAt ?? nowIso,
        updatedAt: dbRevisions[0]?.createdAt ?? nowIso,
      };
    },
    listProjects: async () => {
      if (!canReadProjectInDb(actorSub, projectId)) return [];
      const proj = await createScopedDataClient(actorSub).getProject(projectId);
      return proj ? [proj] : [];
    },
    listSnapshots: async () => [],
    listConversationHistory: async () => {
      if (!canReadProjectInDb(actorSub, projectId)) return [];
      return getActiveThreadsForProject(projectId);
    },
    getChatThread: async (tid: string) => {
      if (tid === "thread-shared-1" && actorSub === "owner-a") {
        const nowIso = new Date().toISOString();
        return {
          id: "thread-shared-1",
          projectId: "proj-shared-1",
          projectTitle: "Nav E2E Project",
          createdBySub: "owner-a",
          title: "Nav E2E Project",
          activeRevisionId: "rev-nav-1",
          activeSessionId: null,
          generationContextJson: { nextSeriesIndex: 1, badges: {} },
          isArchived: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
      }
      const found = dbThreads.get(tid);
      if (!found || !canReadProjectInDb(actorSub, found.projectId)) return null;
      return found;
    },
    listChatThreads: async (pid: string) => {
      if (!canReadProjectInDb(actorSub, pid)) return [];
      return getActiveThreadsForProject(pid);
    },
    createChatThread: async (input: {
      projectId: string;
      title?: string;
      activeRevisionId?: string | null;
    }) => {
      const nowIso = new Date().toISOString();
      const newTid = randomUUID();
      const created: StoredE2eThread = {
        id: newTid,
        projectId: input.projectId,
        projectTitle: threadTitle,
        createdBySub: actorSub,
        title: input.title?.trim() || "New chat",
        activeRevisionId: input.activeRevisionId ?? dbHeadRevisionId,
        activeSessionId: null,
        generationContextJson: { nextSeriesIndex: 1, badges: {} },
        isArchived: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      dbThreads.set(newTid, created);
      await replicaA.registerThreadOwnership({
        projectId: input.projectId,
        threadId: newTid,
        ownerSub: actorSub,
        title: created.title,
      });
      return created;
    },
    updateChatThread: async (input: {
      threadId: string;
      title?: string;
      activeRevisionId?: string | null;
      activeSessionId?: string | null;
    }) => {
      const cur = dbThreads.get(input.threadId);
      if (!cur) throw new Error("Conversation not found.");
      const next: StoredE2eThread = {
        ...cur,
        ...(input.title !== undefined ? { title: input.title, updatedAt: new Date().toISOString() } : {}),
        ...(input.activeRevisionId !== undefined ? { activeRevisionId: input.activeRevisionId } : {}),
        ...(input.activeSessionId !== undefined ? { activeSessionId: input.activeSessionId } : {}),
      };
      dbThreads.set(input.threadId, next);
      return next;
    },
    archiveChatThread: async (tid: string) => {
      const cur = dbThreads.get(tid);
      if (!cur) throw new Error("Conversation not found.");
      const next: StoredE2eThread = {
        ...cur,
        isArchived: true,
        updatedAt: new Date().toISOString(),
      };
      dbThreads.set(tid, next);
      return next;
    },
    getSharedCardPreview: async (input: { projectId: string; cardKey?: string }) => {
      if (!canReadProjectInDb(actorSub, input.projectId)) return null;
      const isOwner = actorSub === projectOwnerSub;
      let isEditor = isOwner;
      for (const m of dbThreadMembers.values()) {
        if (m.projectId === input.projectId && m.userSub === actorSub && m.role === "EDITOR") {
          isEditor = true;
        }
      }
      const headCards = dbRevisions[0]?.cardsMap ?? {};
      return {
        projectId,
        title: threadTitle,
        cardKey: input.cardKey ?? Object.keys(headCards)[0] ?? "minion_clockwork_owl",
        headRevisionId: dbHeadRevisionId,
        canEditProject: isEditor,
        cardsMap: headCards,
      };
    },
    commitProjectPatch: async (input: {
      projectId: string;
      expectedBaseRevisionId: string;
      patches?: Array<{ op: string; path: string; value?: unknown }>;
      proposedCardsMap?: Record<string, unknown>;
      source?: string;
      summary?: string;
    }) => {
      if (input.expectedBaseRevisionId !== dbHeadRevisionId) {
        return {
          ok: false as const,
          conflict: { headRevisionId: dbHeadRevisionId },
        };
      }
      const nextCards: Record<string, unknown> = input.proposedCardsMap
        ? (JSON.parse(JSON.stringify(input.proposedCardsMap)) as Record<string, unknown>)
        : (JSON.parse(JSON.stringify(dbRevisions[0]?.cardsMap ?? {})) as Record<string, unknown>);
      if (!input.proposedCardsMap && Array.isArray(input.patches)) {
        for (const p of input.patches) {
          if ((p.op === "replace" || p.op === "add") && p.path.startsWith("/cards_map/")) {
            const rawKey = p.path.slice("/cards_map/".length).replace(/~1/g, "/").replace(/~0/g, "~");
            nextCards[rawKey] = p.value;
          }
        }
      }
      const nextNum = (dbRevisions[0]?.revisionNumber ?? 1) + 1;
      const nextRev: StoredE2eRevision = {
        id: `rev-${nextNum}`,
        projectId: input.projectId,
        parentRevisionId: dbHeadRevisionId,
        revisionNumber: nextNum,
        authorSub: actorSub,
        source: input.source ?? "USER_EDIT",
        summary: input.summary ?? `Revision ${nextNum}`,
        cardsMap: nextCards,
        testsMap: {},
        encounterSpec: null,
        validationStatus: "PASSED",
        createdAt: new Date().toISOString(),
      };
      dbHeadRevisionId = nextRev.id;
      dbRevisions = [nextRev, ...dbRevisions];
      return { ok: true as const, revision: nextRev };
    },
    listSavedContent: async () => ({
      projects: [],
      editableCards: [],
      publishedCards: [],
      decks: [],
    }),
    executeGraphQL: async (query: string) => {
      if (query.includes("LatestArtworkProposal") || query.includes("allAuthoringChatMessages")) {
        return {
          allAuthoringChatMessages: {
            nodes: [...rows].reverse(),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
          authoringProjectById: {
            title: threadTitle,
            headRevisionId: dbHeadRevisionId,
            head: { cardsMap: dbRevisions[0]?.cardsMap ?? {} },
          },
        };
      }
      if (query.includes("ArtifactUsage")) {
        return {
          authoringProjectById: {
            title: threadTitle,
            headRevisionId: dbHeadRevisionId,
            head: { cardsMap: dbRevisions[0]?.cardsMap ?? {} },
          },
        };
      }
      return {};
    },
  };
}

const dataClient = createScopedDataClient(projectOwnerSub);

function buildReplicaSchema(getReplica: () => InstanceType<typeof AuthoringSharingService>) {
  const proxySharing = new Proxy({} as InstanceType<typeof AuthoringSharingService>, {
    get(_target, prop) {
      const svc = getReplica();
      const val = (svc as unknown as Record<PropertyKey, unknown>)[prop];
      return typeof val === "function" ? val.bind(svc) : val;
    },
  });

  return createAuthoringAgentGraphQLSchema({
    sharingService: proxySharing,
    createDataClient: (auth) => createScopedDataClient(auth.userSub) as never,
    createQueue: (tid, sub) => {
      const q = new ChatQueue(tid, sub);
      const origAdd = q.add.bind(q);
      q.add = async (...args: Parameters<typeof origAdd>) => {
        if (failNextFollowUpError) {
          const errText = failNextFollowUpError;
          failNextFollowUpError = "";
          throw new Error(errText);
        }
        return origAdd(...args);
      };
      return q;
    },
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
      if (!params.retryOf) await dataClient.upsertChatMessage(userRow);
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

async function readBodyText(req: http.IncomingMessage): Promise<string> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw;
}

function resolveBearerActor(
  req: http.IncomingMessage,
  connectionParams?: Record<string, unknown>
): KnownActor | null {
  const raw =
    (typeof req.headers.authorization === "string" && req.headers.authorization) ||
    String(connectionParams?.Authorization ?? connectionParams?.authorization ?? "");
  const token = raw.startsWith("Bearer ") ? raw.slice(7).trim() : raw.trim();
  return actorsByToken.get(token) ?? null;
}

function canReadProjectInDb(actorSub: string | undefined, requestedProjectId: string): boolean {
  if (!actorSub || requestedProjectId !== projectId) return false;
  if (actorSub === projectOwnerSub) return true;
  for (const m of dbThreadMembers.values()) {
    if (m.projectId === requestedProjectId && m.userSub === actorSub) return true;
  }
  return false;
}

function buildMockPostGraphileProjectPayload() {
  const nowIso = new Date().toISOString();
  const threadNode = {
    id: threadId,
    projectId,
    createdBySub: projectOwnerSub,
    title: threadTitle,
    activeRevisionId: "rev-1",
    activeSessionId: null,
    generationContextJson: { badges: {} },
    isArchived: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const revNode = {
    id: "rev-1",
    projectId,
    parentRevisionId: null,
    mergeParentRevisionId: null,
    revisionNumber: 1,
    authorSub: projectOwnerSub,
    source: "INITIAL",
    summary: "Initial Clockwork Owl card",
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
    encounterSpec: null,
    testsMap: {},
    validationStatus: "VALID",
    validationReport: null,
    createdAt: nowIso,
  };
  return {
    id: projectId,
    ownerSub: projectOwnerSub,
    slug: "soundstage-12",
    title: threadTitle,
    scope: "SINGLE_CARD",
    headRevisionId: "rev-1",
    defaultStyleSheetArtHash: null,
    defaultPaletteHexes: [],
    isArchived: false,
    createdAt: nowIso,
    updatedAt: nowIso,
    threads: { nodes: [threadNode] },
    headRevision: revNode,
    revisionsConn: { nodes: [revNode] },
  };
}

async function main() {
  await resetState();
  const resolveAuth = async (
    req: http.IncomingMessage,
    connectionParams?: Record<string, unknown>
  ) => {
    const actor = resolveBearerActor(req, connectionParams);
    return actor
      ? {
          userSub: actor.sub,
          accessToken: actor.token,
          username: actor.username,
          isGuest: actor.isGuest,
        }
      : null;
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
    res.setHeader(
      "Access-Control-Allow-Headers",
      "content-type, authorization, traceparent, tracestate, baggage"
    );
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

    // Single-issuer mock Keycloak OIDC discovery + login page for unmocked EDITOR sign-in redirects
    if (url.pathname === "/realms/hiddenswitch/.well-known/openid-configuration") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(
          JSON.stringify({
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
            token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
            userinfo_endpoint: `${ISSUER}/protocol/openid-connect/userinfo`,
            jwks_uri: `${ISSUER}/protocol/openid-connect/certs`,
            response_types_supported: ["code"],
            subject_types_supported: ["public"],
            id_token_signing_alg_values_supported: ["RS256"],
          })
        );
      return;
    }
    if (url.pathname === "/realms/hiddenswitch/protocol/openid-connect/auth") {
      res
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end(
          `<!doctype html><html><body><h1 data-testid="keycloak-oidc-login">Sign in to Spellsource</h1><p>Client: ${
            url.searchParams.get("client_id") ?? ""
          }</p></body></html>`
        );
      return;
    }
    if (url.pathname === "/realms/hiddenswitch/protocol/openid-connect/userinfo") {
      const actor = resolveBearerActor(req);
      if (!actor) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(
          JSON.stringify({
            sub: actor.sub,
            preferred_username: actor.username,
          })
        );
      return;
    }

    if (url.pathname === "/__test/reset" && req.method === "POST") {
      const raw = await readBodyText(req);
      const body = raw ? (JSON.parse(raw) as Parameters<typeof resetState>[0]) : undefined;
      resetArtReviewMemoryStoresForTesting();
      await resetState(body);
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
      const raw = await readBodyText(req);
      const body = raw ? (JSON.parse(raw) as { chunks?: UIMessageChunk[] }) : {};
      for (const c of body.chunks ?? []) activeModelController?.enqueue(c);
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
      const raw = await readBodyText(req);
      const body = raw ? (JSON.parse(raw) as { errorText?: string }) : {};
      const errorText = String(body.errorText ?? "The response failed before it finished.");
      activeModelController?.enqueue({ type: "error", errorText } as UIMessageChunk);
      activeModelController?.close();
      activeModelController = null;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === "/__test/drop-ws" && req.method === "POST") {
      let dropped = 0;
      for (const wsSrv of wsServers) {
        for (const client of wsSrv.wss.clients) {
          client.terminate();
          dropped++;
        }
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ok: true, dropped }));
      return;
    }
    if (url.pathname === "/__test/blackhole-ws" && req.method === "POST") {
      const raw = await readBodyText(req);
      const body = raw ? (JSON.parse(raw) as { enabled?: boolean }) : {};
      blackholeWsOutgoing = Boolean(body.enabled);
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ok: true, blackholeWsOutgoing }));
      return;
    }
    if (url.pathname === "/__test/fail-next-followup" && req.method === "POST") {
      const raw = await readBodyText(req);
      const body = raw ? (JSON.parse(raw) as { errorText?: string }) : {};
      failNextFollowUpError = String(
        body.errorText ?? "Workshop connection interrupted. Please try sending again."
      );
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ok: true, errorText: failNextFollowUpError }));
      return;
    }

    // Intercept server/PostGraphile GraphQL operations (`createAccount`, `GetAuthoringProject`,
    // `ListAuthoringSnapshots`, `AuthoringConversationHistory`) so unmocked Next.js SSR & API routes
    // exercise real Keycloak Guest JWT issuance and FORCE RLS visibility!
    if (req.method === "POST" && url.pathname === "/graphql") {
      const rawBody = await readBodyText(req);
      const parsed = rawBody
        ? (JSON.parse(rawBody) as { query?: string; variables?: Record<string, unknown> })
        : {};
      const q = parsed.query ?? "";
      if (q.includes("createAccount") && q.includes("guest: true")) {
        const guest = mintGuestJwtActor();
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(
            JSON.stringify({
              data: {
                createAccount: {
                  userEntity: { id: guest.sub, username: guest.username },
                  accessToken: { token: guest.token },
                },
              },
            })
          );
        return;
      }
      if (q.includes("authoringProjectById")) {
        const actor = resolveBearerActor(req);
        const requestedId = String(parsed.variables?.id ?? "");
        const allowed = canReadProjectInDb(actor?.sub, requestedId);
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(
            JSON.stringify({
              data: {
                authoringProjectById: allowed ? buildMockPostGraphileProjectPayload() : null,
              },
            })
          );
        return;
      }
      if (q.includes("allAuthoringGameSnapshots")) {
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ data: { allAuthoringGameSnapshots: { nodes: [] } } }));
        return;
      }
      if (q.includes("allAuthoringChatThreads")) {
        const actor = resolveBearerActor(req);
        const allowed = canReadProjectInDb(actor?.sub, projectId);
        const nowIso = new Date().toISOString();
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(
            JSON.stringify({
              data: {
                allAuthoringChatThreads: {
                  nodes: allowed
                    ? [
                        {
                          id: threadId,
                          projectId,
                          title: threadTitle,
                          isArchived: false,
                          createdAt: nowIso,
                          updatedAt: nowIso,
                          project: { title: threadTitle, isArchived: false },
                        },
                      ]
                    : [],
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            })
          );
        return;
      }

      // Replay buffered body into a synthetic IncomingMessage for Replica A / Replica B handler
      const replayReq = Object.assign(
        (async function* () {
          yield Buffer.from(rawBody, "utf8");
        })(),
        {
          method: req.method,
          url: req.url,
          headers: req.headers,
        }
      ) as unknown as http.IncomingMessage;
      const handler = httpHandlers[rrHttp++ % httpHandlers.length];
      void handler(replayReq, res);
      return;
    }

    const handler = httpHandlers[rrHttp++ % httpHandlers.length];
    void handler(req, res);
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url || "/", `http://127.0.0.1:${PORT}`).pathname;
    if (pathname === "/subscriptions" || pathname === "/graphql") {
      const targetWs = wsServers[rrWs++ % wsServers.length];
      targetWs.wss.handleUpgrade(req, socket, head, (client) => {
        const origSend = client.send.bind(client);
        client.send = ((data: unknown, ...rest: unknown[]) => {
          if (blackholeWsOutgoing && typeof data === "string") {
            if (data.includes('"type":"next"') || data.includes('"type":"complete"')) {
              const maybeCb = rest.find((arg) => typeof arg === "function") as
                | ((err?: Error) => void)
                | undefined;
              maybeCb?.();
              return;
            }
          }
          return (origSend as (...a: unknown[]) => unknown)(data, ...rest);
        }) as typeof client.send;
        targetWs.wss.emit("connection", client, req);
      });
    } else {
      socket.destroy();
    }
  });

  server.listen(PORT, "127.0.0.1", () => {
    console.log(
      `[sharing-test-backend] 2-replica load-balanced single-issuer backend listening on http://127.0.0.1:${PORT}`
    );
  });
}

void main();
