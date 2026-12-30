import { randomBytes, randomUUID } from "node:crypto";
import { getOptionalRedisClient } from "../../lib/redis-client";
import { getServerConfig } from "../config";
import {
  AuthoringGraphQLDataClient,
  type AuthoringChatMessageRecord,
} from "./graphql-data-client";
import {
  fgaArtifact,
  fgaProject,
  fgaThread,
  fgaUser,
  getAuthoringOpenFgaClient,
  type FgaTupleKey,
  type OpenFgaClient,
} from "./openfga-client";

export type AuthoringAccessRole = "OWNER" | "EDITOR" | "VIEWER" | "NONE";
export type ShareScope = "THREAD" | "ARTIFACT" | "PROJECT";
export type ShareLinkRole = "VIEWER" | "EDITOR";
export type ArtifactKind = "CARD" | "SPRITE" | "VFX" | "DECK" | "SNAPSHOT" | "GENERIC";

export interface SharingAuthContext {
  userSub: string;
  accessToken: string;
}

export interface AuthoringParticipantProfile {
  userSub: string;
  username: string;
  displayName: string;
  avatarInitials: string;
  avatarColor: string;
  role: AuthoringAccessRole;
}

export interface AuthoringShareLinkRecord {
  id: string;
  token: string;
  scope: ShareScope;
  projectId: string;
  threadId?: string | null;
  artifactKey?: string | null;
  artifactKind?: ArtifactKind | null;
  title: string;
  role: ShareLinkRole;
  requiresAuth: boolean;
  createdBySub: string;
  createdAt: string;
  expiresAt?: string | null;
  revokedAt?: string | null;
  participants?: AuthoringParticipantProfile[];
}

export interface ResolvedSharedBundleRecord {
  link: AuthoringShareLinkRecord;
  participants: AuthoringParticipantProfile[];
  requiresSignIn: boolean;
  project?: Record<string, unknown> | null;
  thread?: Record<string, unknown> | null;
  messages?: AuthoringChatMessageRecord[];
}

export interface AuthoringConversationAccess {
  role: AuthoringAccessRole;
  canView: boolean;
  canEdit: boolean;
  canManageSharing: boolean;
  canDeleteAnyMessage: boolean;
}

export interface AuthoringShareSummary {
  scope: ShareScope;
  projectId: string;
  threadId?: string | null;
  artifactKey?: string | null;
  artifactKind?: ArtifactKind | null;
  title: string;
  ownerSub: string;
  participants: AuthoringParticipantProfile[];
  links: AuthoringShareLinkRecord[];
}

export interface AuthoringManagedShares {
  owned: AuthoringShareSummary[];
  sharedWithMe: Array<{
    scope: ShareScope;
    projectId: string;
    threadId?: string | null;
    artifactKey?: string | null;
    artifactKind?: ArtifactKind | null;
    title: string;
    role: AuthoringAccessRole;
    owner: AuthoringParticipantProfile;
  }>;
}

export interface AuthoringThreadBroadcastEvent {
  type:
    | "USER_MESSAGE_ADDED"
    | "RUN_STARTED"
    | "RUN_FINISHED"
    | "RUN_STOPPED"
    | "MESSAGE_DELETED"
    | "THREAD_REWOUND"
    | "ACCESS_CHANGED"
    | "QUEUE_UPDATED"
    | "REVISION_UPDATED"
    | "PROPOSAL_RESOLVED"
    | "COMPACTING"
    | "COMPACTED";
  seq?: number;
  threadId: string;
  actorSub?: string | null;
  actorDisplayName?: string | null;
  targetUserSub?: string | null;
  newRole?: AuthoringAccessRole | "NONE" | null;
  messageId?: string | null;
  revisionId?: string | null;
  proposalId?: string | null;
  removedMessageIds?: string[];
  timestamp: string;
}

/**
 * Applies missed thread broadcast events (after reconnect / mobile sleep) to a local cached
 * message array, pruning any messages deleted or rewound while offline.
 */
export function reconcileThreadMessagesFromEvents<T extends { id: string }>(
  cachedMessages: T[],
  missedEvents: AuthoringThreadBroadcastEvent[],
): T[] {
  const removed = new Set<string>();
  for (const ev of missedEvents) {
    if (ev.type === "MESSAGE_DELETED" || ev.type === "THREAD_REWOUND") {
      for (const id of ev.removedMessageIds ?? []) removed.add(id);
      if (ev.messageId && (!ev.removedMessageIds || ev.removedMessageIds.length === 0)) {
        removed.add(ev.messageId);
      }
    }
  }
  if (removed.size === 0) return cachedMessages;
  return cachedMessages.filter((m) => !removed.has(m.id));
}

export interface AuthoringNotificationRecord {
  id: string;
  recipientSub: string;
  actorSub: string;
  actorDisplayName: string;
  projectId: string;
  threadId: string;
  threadTitle: string;
  role: "VIEWER" | "EDITOR";
  kind: "THREAD_INVITE" | "ROLE_CHANGED";
  createdAt: string;
  readAt: string | null;
}

export interface SharedMessageAttachmentRecord {
  id: string;
  ownerSub: string;
  projectId: string;
  threadId: string;
  messageId: string;
  sourcePath: string;
  displayName: string;
  mediaType: string;
  createdAt: string;
}

export interface SharingEventBus {
  publish(threadId: string, originId: string, event: AuthoringThreadBroadcastEvent): void;
  subscribe(
    threadId: string,
    originId: string,
    onEvent: (event: AuthoringThreadBroadcastEvent) => void
  ): () => void;
  setActiveRunOwner?(threadId: string, ownerSub: string | null): Promise<void> | void;
  getActiveRunOwner?(threadId: string): Promise<string | null> | string | null;
}

export interface SharingPersistenceAdapter {
  syncThreadMember?(
    params: {
      threadId: string;
      projectId: string;
      userSub: string;
      projectOwnerSub: string;
      role: "EDITOR" | "VIEWER";
      invitedBySub: string;
    },
    auth?: SharingAuthContext | null
  ): Promise<void>;
  removeThreadMember?(
    params: { threadId: string; userSub: string },
    auth?: SharingAuthContext | null
  ): Promise<void>;
  lookupCollaborator?(
    query: string,
    auth?: SharingAuthContext | null
  ): Promise<{
    userSub: string;
    username: string;
    displayName: string;
  } | null>;
  getThreadSharingMeta?(
    threadId: string,
    auth?: SharingAuthContext | null
  ): Promise<{
    threadId: string;
    projectId: string;
    ownerSub: string;
    title: string;
    participants: AuthoringParticipantProfile[];
  } | null>;
  getProjectOwnerSub?(
    projectId: string,
    auth?: SharingAuthContext | null
  ): Promise<{ ownerSub: string; title: string } | null>;
  listShareLinks?(
    filter?: { threadId?: string | null; projectId?: string | null },
    auth?: SharingAuthContext | null
  ): Promise<AuthoringShareLinkRecord[] | null>;
  createShareLink?(
    record: AuthoringShareLinkRecord,
    auth?: SharingAuthContext | null
  ): Promise<AuthoringShareLinkRecord | null>;
  updateShareLink?(
    id: string,
    patch: {
      title?: string;
      role?: ShareLinkRole;
      requiresAuth?: boolean;
      revokedAt?: string | null;
    },
    auth?: SharingAuthContext | null
  ): Promise<boolean | null>;
  resolveSharedBundle?(
    token: string,
    threadId?: string | null,
    auth?: SharingAuthContext | null
  ): Promise<ResolvedSharedBundleRecord | null>;
  claimShareLinkMembership?(
    token: string,
    auth?: SharingAuthContext | null
  ): Promise<{ role: AuthoringAccessRole; bundle?: ResolvedSharedBundleRecord | null } | null>;
  listSharedWithMeThreads?(
    auth?: SharingAuthContext | null
  ): Promise<
    Array<{
      threadId: string;
      projectId: string;
      role: "EDITOR" | "VIEWER";
      projectOwnerSub: string;
      title: string;
    }> | null
  >;
  eventBus?: SharingEventBus;
}

const AVATAR_PALETTE = [
  "#5b6ee1",
  "#c25975",
  "#389870",
  "#c78634",
  "#7b5cd6",
  "#2f89b8",
  "#b8534a",
  "#4c8c4a",
];

export function computeAvatarAppearance(
  userSub: string,
  displayName?: string | null
): { avatarInitials: string; avatarColor: string } {
  const clean = (displayName || userSub || "D").trim();
  const words = clean.split(/[\s._-]+/).filter(Boolean);
  const avatarInitials =
    words.length >= 2
      ? (words[0][0] + words[1][0]).toUpperCase()
      : clean.slice(0, 2).toUpperCase();
  let hash = 0;
  for (let i = 0; i < userSub.length; i++) {
    hash = (hash * 31 + userSub.charCodeAt(i)) >>> 0;
  }
  return {
    avatarInitials: avatarInitials || "D",
    avatarColor: AVATAR_PALETTE[hash % AVATAR_PALETTE.length],
  };
}

export function buildParticipantProfile(params: {
  userSub: string;
  username?: string | null;
  displayName?: string | null;
  role: AuthoringAccessRole;
}): AuthoringParticipantProfile {
  const displayName =
    params.displayName?.trim() || params.username?.trim() || `Designer ${params.userSub.slice(0, 6)}`;
  const username = params.username?.trim() || params.userSub;
  const { avatarInitials, avatarColor } = computeAvatarAppearance(params.userSub, displayName);
  return {
    userSub: params.userSub,
    username,
    displayName,
    avatarInitials,
    avatarColor,
    role: params.role,
  };
}

function normalizeScope(raw: string | undefined | null): ShareScope {
  return raw === "ARTIFACT" ? "ARTIFACT" : raw === "PROJECT" ? "PROJECT" : "THREAD";
}

function normalizeLinkRole(raw: string | undefined | null): ShareLinkRole {
  return raw === "EDITOR" ? "EDITOR" : "VIEWER";
}

function normalizeAccessRole(raw: string | undefined | null): AuthoringAccessRole {
  if (raw === "OWNER" || raw === "EDITOR" || raw === "VIEWER") return raw;
  return "VIEWER";
}

function canSwallowLocalOfflineError(error: unknown): boolean {
  const cfg = getServerConfig();
  if (cfg.inKubernetesCluster || cfg.auth.requireGraphql) return false;
  const msg = error instanceof Error ? error.message : String(error);
  return /ECONNREFUSED|fetch failed|ENOTFOUND|Missing Keycloak Bearer accessToken/i.test(msg);
}

const threadEventsChannel = (threadId: string) => `spellsource:thread-events:${threadId}`;
const activeRunOwnerKey = (threadId: string) => `spellsource:active-run-owner:${threadId}`;

export function createRedisSharingEventBus(): SharingEventBus {
  return {
    publish(threadId, originId, event) {
      const client = getOptionalRedisClient();
      if (!client) return;
      void client
        .publish(threadEventsChannel(threadId), JSON.stringify({ originId, event }))
        .catch(() => undefined);
    },
    subscribe(threadId, originId, onEvent) {
      const baseClient = getOptionalRedisClient();
      if (!baseClient) return () => {};
      let closed = false;
      const sub = baseClient.duplicate();
      const channel = threadEventsChannel(threadId);
      sub.on("error", () => undefined);
      sub.on("message", (ch: string, payload: string) => {
        if (closed || ch !== channel) return;
        try {
          const parsed = JSON.parse(payload) as {
            originId?: string;
            event?: AuthoringThreadBroadcastEvent;
          };
          if (parsed.originId === originId || !parsed.event) return;
          onEvent(parsed.event);
        } catch {
          // Ignore malformed pub/sub frames
        }
      });
      void sub.subscribe(channel).catch(() => undefined);
      return () => {
        if (closed) return;
        closed = true;
        void sub
          .unsubscribe(channel)
          .catch(() => undefined)
          .finally(() => {
            sub.disconnect();
          });
      };
    },
    async setActiveRunOwner(threadId, ownerSub) {
      const client = getOptionalRedisClient();
      if (!client) return;
      if (ownerSub) {
        await client.set(activeRunOwnerKey(threadId), ownerSub, "EX", 3600).catch(() => undefined);
      } else {
        await client.del(activeRunOwnerKey(threadId)).catch(() => undefined);
      }
    },
    async getActiveRunOwner(threadId) {
      const client = getOptionalRedisClient();
      if (!client) return null;
      return (await client.get(activeRunOwnerKey(threadId)).catch(() => null)) ?? null;
    },
  };
}

/**
 * Production PostgreSQL-backed persistence adapter executing over `AuthoringGraphQLDataClient`
 * (PostGraphile RLS + `V54`/`V55` SECURITY DEFINER share RPCs) and Redis cross-pod pub/sub.
 */
export function createGraphQLSharingPersistenceAdapter(): SharingPersistenceAdapter {
  const mkAuthedClient = (auth?: SharingAuthContext | null): AuthoringGraphQLDataClient | null => {
    if (!auth?.userSub) return null;
    if (getServerConfig().inKubernetesCluster && !auth.accessToken) return null;
    return new AuthoringGraphQLDataClient({
      userSub: auth.userSub,
      accessToken: auth.accessToken,
    });
  };

  return {
    eventBus: createRedisSharingEventBus(),

    async syncThreadMember(params, auth) {
      const client = mkAuthedClient(auth);
      if (!client) return;
      try {
        await client.upsertPgThreadMember(params);
      } catch (err) {
        if (!canSwallowLocalOfflineError(err)) throw err;
      }
    },

    async removeThreadMember(params, auth) {
      const client = mkAuthedClient(auth);
      if (!client) return;
      try {
        await client.deletePgThreadMember(params.threadId, params.userSub);
      } catch (err) {
        if (!canSwallowLocalOfflineError(err)) throw err;
      }
    },

    async lookupCollaborator(query, auth) {
      const client = mkAuthedClient(auth);
      if (!client) return null;
      try {
        return await client.lookupCollaborator(query);
      } catch (err) {
        if (canSwallowLocalOfflineError(err)) return null;
        throw err;
      }
    },

    async getThreadSharingMeta(threadId, auth) {
      const client = mkAuthedClient(auth);
      if (!client) return null;
      try {
        const meta = await client.getThreadSharingMeta(threadId);
        if (!meta) return null;
        return {
          threadId: meta.threadId,
          projectId: meta.projectId,
          ownerSub: meta.ownerSub,
          title: meta.title,
          participants: meta.participants.map((p) =>
            buildParticipantProfile({
              userSub: p.userSub,
              username: p.username,
              displayName: p.displayName,
              role: normalizeAccessRole(p.role),
            })
          ),
        };
      } catch (err) {
        if (canSwallowLocalOfflineError(err)) return null;
        throw err;
      }
    },

    async getProjectOwnerSub(projectId, auth) {
      const client = mkAuthedClient(auth);
      if (!client) return null;
      try {
        const proj = await client.getProject(projectId);
        if (!proj) return null;
        return { ownerSub: proj.ownerSub, title: proj.title };
      } catch (err) {
        if (canSwallowLocalOfflineError(err)) return null;
        throw err;
      }
    },

    async listShareLinks(filter, auth) {
      const client = mkAuthedClient(auth);
      if (!client) return null;
      try {
        const rows = await client.listPgShareLinks(filter);
        return rows.map((r) => ({
          id: r.id,
          token: r.token,
          scope: normalizeScope(r.scope),
          projectId: r.projectId,
          threadId: r.threadId ?? null,
          artifactKey: r.artifactKey ?? null,
          artifactKind: (r.artifactKind as ArtifactKind | null) ?? null,
          title: r.title?.trim() || r.artifactKey || "Shared Conversation",
          role: normalizeLinkRole(r.role),
          requiresAuth: Boolean(r.requiresAuth),
          createdBySub: r.createdBySub,
          createdAt: r.createdAt,
          expiresAt: r.expiresAt ?? null,
          revokedAt: r.revokedAt ?? null,
        }));
      } catch (err) {
        if (canSwallowLocalOfflineError(err)) return null;
        throw err;
      }
    },

    async createShareLink(record, auth) {
      const client = mkAuthedClient(auth);
      if (!client) return null;
      try {
        const saved = await client.createPgShareLink({
          id: record.id,
          token: record.token,
          scope: record.scope,
          projectId: record.projectId,
          threadId: record.threadId ?? null,
          artifactKey: record.artifactKey ?? null,
          artifactKind: record.artifactKind ?? null,
          title: record.title,
          role: record.role,
          requiresAuth: record.requiresAuth,
          createdBySub: record.createdBySub,
          expiresAt: record.expiresAt ?? null,
        });
        return {
          ...record,
          id: saved.id,
          createdAt: saved.createdAt,
        };
      } catch (err) {
        if (canSwallowLocalOfflineError(err)) return null;
        throw err;
      }
    },

    async updateShareLink(id, patch, auth) {
      const client = mkAuthedClient(auth);
      if (!client) return null;
      try {
        return await client.updatePgShareLink(id, patch);
      } catch (err) {
        if (canSwallowLocalOfflineError(err)) return null;
        throw err;
      }
    },

    async resolveSharedBundle(token, threadId, auth) {
      const client = new AuthoringGraphQLDataClient(
        {
          userSub: auth?.userSub ?? "",
          accessToken: auth?.accessToken ?? "",
        },
        { allowAnonymous: true }
      );
      try {
        const bundle = await client.resolvePgSharedBundle(token, threadId);
        if (!bundle) return null;
        const participants = bundle.participants.map((p) =>
          buildParticipantProfile({
            userSub: p.userSub,
            username: p.username,
            displayName: p.displayName,
            role: normalizeAccessRole(p.role),
          })
        );
        const link: AuthoringShareLinkRecord = {
          id: bundle.link.id,
          token: bundle.link.token,
          scope: normalizeScope(bundle.link.scope),
          projectId: bundle.link.projectId,
          threadId: bundle.link.threadId ?? null,
          artifactKey: bundle.link.artifactKey ?? null,
          artifactKind: (bundle.link.artifactKind as ArtifactKind | null) ?? null,
          title: bundle.link.title,
          role: normalizeLinkRole(bundle.link.role),
          requiresAuth: Boolean(bundle.link.requiresAuth),
          createdBySub: bundle.link.createdBySub,
          createdAt: bundle.link.createdAt,
          expiresAt: bundle.link.expiresAt ?? null,
          revokedAt: null,
          participants,
        };
        return {
          link,
          participants,
          requiresSignIn: bundle.requiresSignIn,
          project: bundle.project ?? null,
          thread: bundle.thread ?? null,
          messages: bundle.messages ?? [],
        };
      } catch (err) {
        if (canSwallowLocalOfflineError(err)) return null;
        throw err;
      }
    },

    async claimShareLinkMembership(token, auth) {
      const client = mkAuthedClient(auth);
      if (!client) return null;
      try {
        const claimed = await client.claimPgShareLinkMembership(token);
        if (!claimed) return null;
        const bundle = await this.resolveSharedBundle?.(token, null, auth);
        return {
          role: normalizeAccessRole(claimed.role),
          bundle: bundle ?? null,
        };
      } catch (err) {
        if (canSwallowLocalOfflineError(err)) return null;
        throw err;
      }
    },

    async listSharedWithMeThreads(auth) {
      const client = mkAuthedClient(auth);
      if (!client) return null;
      try {
        return await client.listPgSharedWithMeThreads();
      } catch (err) {
        if (canSwallowLocalOfflineError(err)) return null;
        throw err;
      }
    },
  };
}

export class AuthoringSharingService {
  private readonly instanceId = randomUUID();
  private readonly linksByToken = new Map<string, AuthoringShareLinkRecord>();
  private readonly linksById = new Map<string, AuthoringShareLinkRecord>();
  private readonly threadMeta = new Map<
    string,
    { projectId: string; ownerSub: string; title: string }
  >();
  private readonly profiles = new Map<string, { username: string; displayName: string }>();
  private readonly threadEventListeners = new Map<
    string,
    Set<(event: AuthoringThreadBroadcastEvent) => void>
  >();
  private readonly notificationsByUser = new Map<string, AuthoringNotificationRecord[]>();
  private readonly claimedProposals = new Map<string, { claimedBySub: string; claimedAt: string }>();
  private readonly sharedAttachmentsById = new Map<string, SharedMessageAttachmentRecord>();
  private readonly eventSeqByThread = new Map<string, number>();
  private readonly recentEventsByThread = new Map<string, AuthoringThreadBroadcastEvent[]>();
  private readonly activeRunOwnerByThread = new Map<string, string>();

  constructor(
    private readonly fga: OpenFgaClient = getAuthoringOpenFgaClient(),
    private readonly persistence?: SharingPersistenceAdapter
  ) {}

  registerProfile(userSub: string, username: string, displayName?: string): void {
    this.profiles.set(userSub, {
      username,
      displayName: displayName?.trim() || username,
    });
  }

  getProfile(userSub: string, role: AuthoringAccessRole): AuthoringParticipantProfile {
    const known = this.profiles.get(userSub);
    return buildParticipantProfile({
      userSub,
      username: known?.username,
      displayName: known?.displayName,
      role,
    });
  }

  getThreadOwnerSub(threadId: string): string | null {
    return this.threadMeta.get(threadId)?.ownerSub ?? null;
  }

  getThreadProjectId(threadId: string): string | null {
    return this.threadMeta.get(threadId)?.projectId ?? null;
  }

  private cacheLink(record: AuthoringShareLinkRecord): void {
    if (record.revokedAt) {
      this.linksByToken.delete(record.token);
      this.linksById.set(record.id, { ...record });
      return;
    }
    this.linksById.set(record.id, { ...record });
    this.linksByToken.set(record.token, { ...record });
  }

  /**
   * Ensures OpenFGA has the `(project, owner)` and `(thread, project)` parent tuples registered.
   */
  async registerThreadOwnership(params: {
    projectId: string;
    threadId: string;
    ownerSub: string;
    title?: string;
  }): Promise<void> {
    const prev = this.threadMeta.get(params.threadId);
    this.threadMeta.set(params.threadId, {
      projectId: params.projectId,
      ownerSub: params.ownerSub,
      title: params.title?.trim() || prev?.title || "Conversation",
    });
    const writes: FgaTupleKey[] = [
      { user: fgaUser(params.ownerSub), relation: "owner", object: fgaProject(params.projectId) },
      { user: fgaProject(params.projectId), relation: "project", object: fgaThread(params.threadId) },
      { user: fgaUser(params.ownerSub), relation: "owner", object: fgaThread(params.threadId) },
    ];
    await this.fga.writeTuples(writes);
  }

  /**
   * Hydrates thread ownership & collaborator tuples into OpenFGA from PostgreSQL on any pod
   * that has not yet cached this thread in local memory.
   */
  async ensureThreadHydrated(
    threadId: string,
    auth?: SharingAuthContext | null,
    projectIdHint?: string | null
  ): Promise<{ projectId: string; ownerSub: string; title: string } | null> {
    const dbMeta = await this.persistence?.getThreadSharingMeta?.(threadId, auth);
    if (dbMeta) {
      for (const p of dbMeta.participants) {
        this.registerProfile(p.userSub, p.username, p.displayName);
      }
      await this.registerThreadOwnership({
        projectId: dbMeta.projectId,
        threadId: dbMeta.threadId,
        ownerSub: dbMeta.ownerSub,
        title: dbMeta.title,
      });
      const memberWrites: FgaTupleKey[] = dbMeta.participants
        .filter((p) => p.userSub !== dbMeta.ownerSub && (p.role === "EDITOR" || p.role === "VIEWER"))
        .map((p) => ({
          user: fgaUser(p.userSub),
          relation: p.role === "EDITOR" ? "editor" : "viewer",
          object: fgaThread(threadId),
        }));
      if (memberWrites.length > 0) {
        await this.fga.writeTuples(memberWrites);
      }
      return {
        projectId: dbMeta.projectId,
        ownerSub: dbMeta.ownerSub,
        title: dbMeta.title,
      };
    }

    const cached = this.threadMeta.get(threadId);
    if (cached) {
      if (projectIdHint && cached.projectId !== projectIdHint) {
        await this.registerThreadOwnership({
          projectId: projectIdHint,
          threadId,
          ownerSub: cached.ownerSub,
          title: cached.title,
        });
        return this.threadMeta.get(threadId) ?? cached;
      }
      return cached;
    }
    return null;
  }

  async getConversationAccess(
    userSub: string | null | undefined,
    threadId: string,
    shareToken?: string | null,
    auth?: SharingAuthContext | null
  ): Promise<AuthoringConversationAccess> {
    if (auth?.userSub) {
      await this.ensureThreadHydrated(threadId, auth);
    }

    // When a shareToken is explicitly supplied, validate the share link first so revoked/expired
    // links cannot linger if a stale wildcard tuple existed on another pod.
    if (shareToken) {
      const link = await this.resolveShareLinkAsync(shareToken, auth);
      if (
        link &&
        ((link.scope === "THREAD" && link.threadId === threadId) || link.scope === "PROJECT")
      ) {
        // Owner opening their own share link retains OWNER rights
        if (userSub && (link.createdBySub === userSub || this.threadMeta.get(threadId)?.ownerSub === userSub)) {
          return {
            role: "OWNER",
            canView: true,
            canEdit: true,
            canManageSharing: true,
            canDeleteAnyMessage: true,
          };
        }
        if (link.role === "EDITOR" && Boolean(userSub)) {
          return {
            role: "EDITOR",
            canView: true,
            canEdit: true,
            canManageSharing: false,
            canDeleteAnyMessage: false,
          };
        }
        if (link.role === "VIEWER" && (!link.requiresAuth || Boolean(userSub))) {
          // If the signed-in user was also directly invited as EDITOR/OWNER, check FGA below before capping at VIEWER
          if (!userSub) {
            return {
              role: "VIEWER",
              canView: true,
              canEdit: false,
              canManageSharing: false,
              canDeleteAnyMessage: false,
            };
          }
        }
      } else if (!userSub) {
        return {
          role: "NONE",
          canView: false,
          canEdit: false,
          canManageSharing: false,
          canDeleteAnyMessage: false,
        };
      }
    }

    const fgaSubject = userSub ? fgaUser(userSub) : "user:*";
    const obj = fgaThread(threadId);
    const [isOwner, canEdit, canView] = await Promise.all([
      userSub ? this.fga.check({ user: fgaSubject, relation: "can_manage_sharing", object: obj }) : Promise.resolve(false),
      userSub ? this.fga.check({ user: fgaSubject, relation: "can_edit", object: obj }) : Promise.resolve(false),
      this.fga.check({ user: fgaSubject, relation: "can_view", object: obj }),
    ]);

    if (isOwner) {
      return {
        role: "OWNER",
        canView: true,
        canEdit: true,
        canManageSharing: true,
        canDeleteAnyMessage: true,
      };
    }
    if (canEdit) {
      return {
        role: "EDITOR",
        canView: true,
        canEdit: true,
        canManageSharing: false,
        canDeleteAnyMessage: false,
      };
    }
    if (canView) {
      return {
        role: "VIEWER",
        canView: true,
        canEdit: false,
        canManageSharing: false,
        canDeleteAnyMessage: false,
      };
    }

    // Signed-in viewer via valid shareToken who had no direct FGA tuple yet
    if (shareToken && userSub) {
      const link = await this.resolveShareLinkAsync(shareToken, auth);
      if (
        link &&
        ((link.scope === "THREAD" && link.threadId === threadId) || link.scope === "PROJECT") &&
        link.role === "VIEWER"
      ) {
        return {
          role: "VIEWER",
          canView: true,
          canEdit: false,
          canManageSharing: false,
          canDeleteAnyMessage: false,
        };
      }
    }

    return {
      role: "NONE",
      canView: false,
      canEdit: false,
      canManageSharing: false,
      canDeleteAnyMessage: false,
    };
  }

  async canDeleteOrRewindMessage(params: {
    actorSub: string;
    threadId: string;
    messageAuthorSub: string;
    rewind: boolean;
    auth?: SharingAuthContext | null;
  }): Promise<boolean> {
    const access = await this.getConversationAccess(
      params.actorSub,
      params.threadId,
      null,
      params.auth
    );
    if (!access.canView) return false;
    if (access.canDeleteAnyMessage) return true;
    if (access.canEdit && !params.rewind && params.actorSub === params.messageAuthorSub) {
      return true;
    }
    return false;
  }

  async inviteCollaborator(params: {
    actorSub: string;
    projectId: string;
    threadId: string;
    targetUserSub: string;
    targetUsername?: string;
    targetDisplayName?: string;
    role: "VIEWER" | "EDITOR";
    auth?: SharingAuthContext | null;
  }): Promise<AuthoringShareSummary> {
    const access = await this.getConversationAccess(
      params.actorSub,
      params.threadId,
      null,
      params.auth
    );
    if (!access.canManageSharing) {
      throw new Error("FORBIDDEN: Only the owner can manage sharing for this conversation.");
    }

    const lookedUp = await this.persistence?.lookupCollaborator?.(
      params.targetUserSub,
      params.auth
    );
    const resolvedTargetSub = lookedUp?.userSub ?? params.targetUserSub;
    const resolvedUsername =
      lookedUp?.username ?? params.targetUsername ?? resolvedTargetSub;
    const resolvedDisplayName =
      lookedUp?.displayName ?? params.targetDisplayName ?? resolvedUsername;

    if (!this.profiles.has(resolvedTargetSub) || lookedUp) {
      this.registerProfile(resolvedTargetSub, resolvedUsername, resolvedDisplayName);
    }

    const obj = fgaThread(params.threadId);
    const target = fgaUser(resolvedTargetSub);
    const oppositeRelation = params.role === "EDITOR" ? "viewer" : "editor";
    const nextRelation = params.role === "EDITOR" ? "editor" : "viewer";
    await this.fga.writeTuples(
      [{ user: target, relation: nextRelation, object: obj }],
      [{ user: target, relation: oppositeRelation, object: obj }]
    );

    const meta = this.threadMeta.get(params.threadId);
    await this.persistence?.syncThreadMember?.(
      {
        threadId: params.threadId,
        projectId: params.projectId,
        userSub: resolvedTargetSub,
        projectOwnerSub: meta?.ownerSub ?? params.actorSub,
        role: params.role,
        invitedBySub: params.actorSub,
      },
      params.auth
    );

    this.publishThreadEvent({
      type: "ACCESS_CHANGED",
      threadId: params.threadId,
      actorSub: params.actorSub,
      targetUserSub: resolvedTargetSub,
      newRole: params.role,
      timestamp: new Date().toISOString(),
    });
    if (resolvedTargetSub !== params.actorSub) {
      const actorProfile = this.getProfile(params.actorSub, "OWNER");
      const list = this.notificationsByUser.get(resolvedTargetSub) ?? [];
      list.unshift({
        id: randomUUID(),
        recipientSub: resolvedTargetSub,
        actorSub: params.actorSub,
        actorDisplayName: actorProfile.displayName,
        projectId: params.projectId,
        threadId: params.threadId,
        threadTitle: meta?.title ?? "Shared conversation",
        role: params.role,
        kind: "THREAD_INVITE",
        createdAt: new Date().toISOString(),
        readAt: null,
      });
      this.notificationsByUser.set(resolvedTargetSub, list.slice(0, 100));
    }
    return this.getThreadShareSummary(params.actorSub, params.threadId, params.auth);
  }

  async removeCollaborator(params: {
    actorSub: string;
    threadId: string;
    targetUserSub: string;
    auth?: SharingAuthContext | null;
  }): Promise<AuthoringShareSummary> {
    const access = await this.getConversationAccess(
      params.actorSub,
      params.threadId,
      null,
      params.auth
    );
    if (!access.canManageSharing && params.actorSub !== params.targetUserSub) {
      throw new Error("FORBIDDEN: Only the owner can remove collaborators.");
    }
    const obj = fgaThread(params.threadId);
    const target = fgaUser(params.targetUserSub);
    await this.fga.writeTuples([], [
      { user: target, relation: "viewer", object: obj },
      { user: target, relation: "editor", object: obj },
    ]);
    await this.persistence?.removeThreadMember?.(
      {
        threadId: params.threadId,
        userSub: params.targetUserSub,
      },
      params.auth
    );
    this.publishThreadEvent({
      type: "ACCESS_CHANGED",
      threadId: params.threadId,
      actorSub: params.actorSub,
      targetUserSub: params.targetUserSub,
      newRole: "NONE",
      timestamp: new Date().toISOString(),
    });
    return this.getThreadShareSummary(params.actorSub, params.threadId, params.auth);
  }

  async createOrUpdateShareLink(params: {
    actorSub: string;
    scope: ShareScope;
    projectId: string;
    threadId?: string | null;
    artifactKey?: string | null;
    artifactKind?: ArtifactKind | null;
    title?: string;
    role: ShareLinkRole;
    requiresAuth?: boolean;
    rotate?: boolean;
    auth?: SharingAuthContext | null;
  }): Promise<AuthoringShareLinkRecord> {
    if (params.threadId) {
      await this.ensureThreadHydrated(params.threadId, params.auth, params.projectId);
    }

    const targetObj =
      params.scope === "THREAD" && params.threadId
        ? fgaThread(params.threadId)
        : params.scope === "ARTIFACT" && params.artifactKey
        ? fgaArtifact(params.projectId, params.artifactKey)
        : fgaProject(params.projectId);

    if (params.scope === "ARTIFACT" && params.artifactKey) {
      await this.fga.writeTuples([
        { user: fgaProject(params.projectId), relation: "project", object: targetObj },
        ...(params.threadId
          ? [{ user: fgaThread(params.threadId), relation: "thread" as const, object: targetObj }]
          : []),
      ]);
    }

    let canManage = await this.fga.check({
      user: fgaUser(params.actorSub),
      relation: "can_manage_sharing",
      object: targetObj,
    });
    if (!canManage && params.auth?.userSub === params.actorSub) {
      const projOwner = await this.persistence?.getProjectOwnerSub?.(params.projectId, params.auth);
      if (projOwner?.ownerSub === params.actorSub) {
        await this.fga.writeTuples([
          { user: fgaUser(params.actorSub), relation: "owner", object: fgaProject(params.projectId) },
        ]);
        canManage = await this.fga.check({
          user: fgaUser(params.actorSub),
          relation: "can_manage_sharing",
          object: targetObj,
        });
      }
    }
    if (!canManage) {
      throw new Error("FORBIDDEN: Only the owner can create share links.");
    }

    const requiresAuth = params.role === "EDITOR" ? true : Boolean(params.requiresAuth);

    const persistedLinks = await this.persistence?.listShareLinks?.(
      {
        projectId: params.projectId,
        ...(params.threadId ? { threadId: params.threadId } : {}),
      },
      params.auth
    );
    const candidateLinks = persistedLinks ?? [...this.linksById.values()];

    let existing: AuthoringShareLinkRecord | undefined;
    for (const l of candidateLinks) {
      if (
        !l.revokedAt &&
        l.scope === params.scope &&
        l.projectId === params.projectId &&
        (l.threadId ?? null) === (params.threadId ?? null) &&
        (l.artifactKey ?? null) === (params.artifactKey ?? null)
      ) {
        existing = l;
        break;
      }
    }

    if (existing && params.rotate) {
      const revokedAt = new Date().toISOString();
      await this.persistence?.updateShareLink?.(
        existing.id,
        { revokedAt },
        params.auth
      );
      existing.revokedAt = revokedAt;
      this.cacheLink(existing);
      existing = undefined;
    }

    const now = new Date().toISOString();
    let record: AuthoringShareLinkRecord;
    if (existing) {
      const nextTitle = params.title?.trim() || existing.title;
      record = {
        ...existing,
        role: params.role,
        requiresAuth,
        title: nextTitle,
      };
      await this.persistence?.updateShareLink?.(
        existing.id,
        {
          title: nextTitle,
          role: params.role,
          requiresAuth,
        },
        params.auth
      );
    } else {
      const draft: AuthoringShareLinkRecord = {
        id: randomUUID(),
        token: randomBytes(18).toString("base64url"),
        scope: params.scope,
        projectId: params.projectId,
        threadId: params.threadId ?? null,
        artifactKey: params.artifactKey ?? null,
        artifactKind: params.artifactKind ?? null,
        title:
          params.title?.trim() ||
          params.artifactKey ||
          (params.threadId ? this.threadMeta.get(params.threadId)?.title : undefined) ||
          "Shared Item",
        role: params.role,
        requiresAuth,
        createdBySub: params.actorSub,
        createdAt: now,
        expiresAt: null,
        revokedAt: null,
      };
      const createdInDb = await this.persistence?.createShareLink?.(draft, params.auth);
      record = createdInDb ?? draft;
    }

    this.cacheLink(record);

    if (record.role === "VIEWER" && !record.requiresAuth) {
      await this.fga.writeTuples([{ user: "user:*", relation: "viewer", object: targetObj }]);
    } else {
      await this.fga.writeTuples([], [{ user: "user:*", relation: "viewer", object: targetObj }]);
    }

    return record;
  }

  async revokeShareLink(
    actorSub: string,
    linkId: string,
    auth?: SharingAuthContext | null
  ): Promise<boolean> {
    let link = this.linksById.get(linkId);
    if (!link && this.persistence?.listShareLinks) {
      const persisted = await this.persistence.listShareLinks(undefined, auth);
      link = persisted?.find((l) => l.id === linkId);
    }
    if (!link || link.revokedAt) return false;
    if (link.createdBySub !== actorSub) {
      if (link.threadId) {
        await this.ensureThreadHydrated(link.threadId, auth, link.projectId);
      }
      const targetObj =
        link.scope === "THREAD" && link.threadId
          ? fgaThread(link.threadId)
          : link.scope === "ARTIFACT" && link.artifactKey
          ? fgaArtifact(link.projectId, link.artifactKey)
          : fgaProject(link.projectId);
      const canManage = await this.fga.check({
        user: fgaUser(actorSub),
        relation: "can_manage_sharing",
        object: targetObj,
      });
      if (!canManage) {
        throw new Error("FORBIDDEN: Only the owner can revoke this share link.");
      }
    }
    const revokedAt = new Date().toISOString();
    await this.persistence?.updateShareLink?.(link.id, { revokedAt }, auth);
    link.revokedAt = revokedAt;
    this.cacheLink(link);

    const targetObj =
      link.scope === "THREAD" && link.threadId
        ? fgaThread(link.threadId)
        : link.scope === "ARTIFACT" && link.artifactKey
        ? fgaArtifact(link.projectId, link.artifactKey)
        : fgaProject(link.projectId);
    await this.fga.writeTuples([], [{ user: "user:*", relation: "viewer", object: targetObj }]);
    if (link.threadId) {
      this.publishThreadEvent({
        type: "ACCESS_CHANGED",
        threadId: link.threadId,
        actorSub,
        timestamp: new Date().toISOString(),
      });
    }
    return true;
  }

  resolveShareLink(token: string): AuthoringShareLinkRecord | null {
    const link = this.linksByToken.get(token);
    if (!link || link.revokedAt) return null;
    if (link.expiresAt && Date.parse(link.expiresAt) <= Date.now()) return null;
    return { ...link };
  }

  async resolveShareLinkAsync(
    token: string,
    auth?: SharingAuthContext | null
  ): Promise<AuthoringShareLinkRecord | null> {
    if (this.persistence?.resolveSharedBundle) {
      const bundle = await this.persistence.resolveSharedBundle(token, null, auth);
      if (bundle?.link) {
        for (const p of bundle.participants) {
          this.registerProfile(p.userSub, p.username, p.displayName);
        }
        return {
          ...bundle.link,
          participants: bundle.participants,
        };
      }
      if (getServerConfig().inKubernetesCluster || getServerConfig().auth.requireGraphql) {
        return null;
      }
    }
    const local = this.resolveShareLink(token);
    if (!local) return null;
    const participants =
      local.scope === "THREAD" && local.threadId
        ? await this.getThreadParticipants(local.threadId, auth)
        : [this.getProfile(local.createdBySub, "OWNER")];
    return { ...local, participants };
  }

  async resolveSharedBundle(
    token: string,
    threadId?: string | null,
    auth?: SharingAuthContext | null
  ): Promise<ResolvedSharedBundleRecord | null> {
    if (this.persistence?.resolveSharedBundle) {
      const bundle = await this.persistence.resolveSharedBundle(token, threadId, auth);
      if (bundle) {
        for (const p of bundle.participants) {
          this.registerProfile(p.userSub, p.username, p.displayName);
        }
        return bundle;
      }
      if (getServerConfig().inKubernetesCluster || getServerConfig().auth.requireGraphql) {
        return null;
      }
    }
    const link = this.resolveShareLink(token);
    if (!link) return null;
    if (link.scope === "THREAD" && threadId && link.threadId && link.threadId !== threadId) {
      return null;
    }
    const participants =
      link.scope === "THREAD" && link.threadId
        ? await this.getThreadParticipants(link.threadId, auth)
        : [this.getProfile(link.createdBySub, "OWNER")];
    const requiresSignIn = Boolean(link.requiresAuth && !auth?.userSub);
    const meta = link.threadId ? this.threadMeta.get(link.threadId) : undefined;
    const resolvedThreadId = threadId || link.threadId || null;
    const threadObj = resolvedThreadId
      ? {
          id: resolvedThreadId,
          projectId: link.projectId,
          title: meta?.title ?? link.title,
          isArchived: false,
        }
      : null;
    const projectObj = requiresSignIn
      ? null
      : {
          id: link.projectId,
          ownerSub: meta?.ownerSub ?? link.createdBySub,
          title: meta?.title ?? link.title,
          scope: "SINGLE_CARD",
          headRevisionId: "rev-shared",
          isShared: true,
          chatThread: threadObj,
          threads: threadObj ? [threadObj] : [],
          headRevision: { id: "rev-shared", projectId: link.projectId, revisionNumber: 1, cardsMap: {} },
        };
    return {
      link: { ...link, participants },
      participants,
      requiresSignIn,
      project: projectObj,
      thread: requiresSignIn ? null : threadObj,
      messages: [],
    };
  }

  async acceptShareLink(params: {
    userSub: string;
    username?: string;
    displayName?: string;
    token: string;
    auth?: SharingAuthContext | null;
  }): Promise<{
    link: AuthoringShareLinkRecord;
    role: AuthoringAccessRole;
  }> {
    if (!params.userSub || !params.userSub.trim()) {
      throw new Error("UNAUTHENTICATED: Sign in required to accept a share link.");
    }
    const link = await this.resolveShareLinkAsync(params.token, params.auth);
    if (!link) {
      throw new Error("NOT_FOUND: Share link is invalid or has been revoked.");
    }
    if (params.username || params.displayName) {
      this.registerProfile(params.userSub, params.username ?? params.userSub, params.displayName);
    }

    const targetObj =
      link.scope === "THREAD" && link.threadId
        ? fgaThread(link.threadId)
        : link.scope === "ARTIFACT" && link.artifactKey
        ? fgaArtifact(link.projectId, link.artifactKey)
        : fgaProject(link.projectId);
    const relation = link.role === "EDITOR" ? "editor" : "viewer";
    if (params.userSub !== link.createdBySub) {
      await this.fga.writeTuples([
        { user: fgaUser(params.userSub), relation, object: targetObj },
      ]);
    }

    if (this.persistence?.claimShareLinkMembership && params.auth?.userSub) {
      await this.persistence.claimShareLinkMembership(params.token, params.auth);
    } else if (link.scope === "THREAD" && link.threadId) {
      const meta = this.threadMeta.get(link.threadId);
      await this.persistence?.syncThreadMember?.(
        {
          threadId: link.threadId,
          projectId: link.projectId,
          userSub: params.userSub,
          projectOwnerSub: meta?.ownerSub ?? link.createdBySub,
          role: link.role,
          invitedBySub: link.createdBySub,
        },
        params.auth
      );
    }

    return { link, role: params.userSub === link.createdBySub ? "OWNER" : link.role };
  }

  async getThreadParticipants(
    threadId: string,
    auth?: SharingAuthContext | null
  ): Promise<AuthoringParticipantProfile[]> {
    const dbMeta = await this.persistence?.getThreadSharingMeta?.(threadId, auth);
    if (dbMeta && dbMeta.participants.length > 0) {
      for (const p of dbMeta.participants) {
        this.registerProfile(p.userSub, p.username, p.displayName);
      }
      return dbMeta.participants;
    }

    const tuples = await this.fga.listDirectUsers(fgaThread(threadId), [
      "owner",
      "editor",
      "viewer",
    ]);
    const roleRank: Record<AuthoringAccessRole, number> = {
      OWNER: 3,
      EDITOR: 2,
      VIEWER: 1,
      NONE: 0,
    };
    const bySub = new Map<string, AuthoringAccessRole>();
    const meta = this.threadMeta.get(threadId);
    if (meta?.ownerSub) bySub.set(meta.ownerSub, "OWNER");
    for (const t of tuples) {
      if (t.user === "user:*") continue;
      const sub = t.user.slice("user:".length);
      const role: AuthoringAccessRole =
        t.relation === "owner" ? "OWNER" : t.relation === "editor" ? "EDITOR" : "VIEWER";
      const existing = bySub.get(sub) ?? "NONE";
      if (roleRank[role] > roleRank[existing]) bySub.set(sub, role);
    }
    return [...bySub.entries()]
      .sort((a, b) => roleRank[b[1]] - roleRank[a[1]])
      .map(([sub, role]) => this.getProfile(sub, role));
  }

  async getThreadShareSummary(
    actorSub: string,
    threadId: string,
    auth?: SharingAuthContext | null
  ): Promise<AuthoringShareSummary> {
    const meta = await this.ensureThreadHydrated(threadId, auth);
    const access = await this.getConversationAccess(actorSub, threadId, null, auth);
    if (!access.canView) {
      throw new Error("NOT_FOUND: Conversation not found.");
    }
    const participants = await this.getThreadParticipants(threadId, auth);
    let links: AuthoringShareLinkRecord[] = [];
    if (access.canManageSharing) {
      const persisted = await this.persistence?.listShareLinks?.({ threadId }, auth);
      const source = persisted ?? [...this.linksById.values()];
      links = source
        .filter((l) => !l.revokedAt && l.scope === "THREAD" && l.threadId === threadId)
        .map((l) => {
          this.cacheLink(l);
          return { ...l, participants };
        });
    }
    const fallbackMeta = meta ?? this.threadMeta.get(threadId);
    return {
      scope: "THREAD",
      projectId: fallbackMeta?.projectId ?? "",
      threadId,
      artifactKey: null,
      artifactKind: null,
      title: fallbackMeta?.title ?? "Conversation",
      ownerSub: fallbackMeta?.ownerSub ?? actorSub,
      participants,
      links,
    };
  }

  async listAllManagedShares(
    actorSub: string,
    auth?: SharingAuthContext | null
  ): Promise<AuthoringManagedShares> {
    const owned: AuthoringShareSummary[] = [];
    const seenKeys = new Set<string>();

    const persistedLinks = await this.persistence?.listShareLinks?.(undefined, auth);
    if (persistedLinks) {
      for (const l of persistedLinks) this.cacheLink(l);
    }
    const allLinks = persistedLinks ?? [...this.linksById.values()];

    // Discover threads from persisted share links so fresh pods include all active shared threads
    for (const link of allLinks) {
      if (!link.revokedAt && link.createdBySub === actorSub && link.scope === "THREAD" && link.threadId) {
        if (!this.threadMeta.has(link.threadId)) {
          await this.ensureThreadHydrated(link.threadId, auth, link.projectId);
        }
      }
    }

    // 1. Owned threads with collaborators or active links
    for (const [threadId, meta] of this.threadMeta.entries()) {
      if (meta.ownerSub !== actorSub) continue;
      const participants = await this.getThreadParticipants(threadId, auth);
      const links = allLinks.filter(
        (l) => !l.revokedAt && l.scope === "THREAD" && l.threadId === threadId
      );
      if (participants.length > 1 || links.length > 0) {
        owned.push({
          scope: "THREAD",
          projectId: meta.projectId,
          threadId,
          artifactKey: null,
          artifactKind: null,
          title: meta.title,
          ownerSub: meta.ownerSub,
          participants,
          links,
        });
        seenKeys.add(`THREAD:${threadId}`);
      }
    }

    // 2. Owned artifact share links
    for (const link of allLinks) {
      if (link.revokedAt || link.createdBySub !== actorSub) continue;
      if (link.scope === "ARTIFACT" && link.artifactKey) {
        const key = `ARTIFACT:${link.projectId}:${link.artifactKey}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        owned.push({
          scope: "ARTIFACT",
          projectId: link.projectId,
          threadId: link.threadId ?? null,
          artifactKey: link.artifactKey,
          artifactKind: link.artifactKind ?? "GENERIC",
          title: link.title,
          ownerSub: actorSub,
          participants: [this.getProfile(actorSub, "OWNER")],
          links: [link],
        });
      }
    }

    // 3. Conversations shared WITH actorSub (where actorSub is not owner)
    const sharedWithMe: AuthoringManagedShares["sharedWithMe"] = [];
    const seenSharedThreads = new Set<string>();

    const dbShared = await this.persistence?.listSharedWithMeThreads?.(auth);
    if (dbShared) {
      for (const row of dbShared) {
        if (row.projectOwnerSub === actorSub || seenSharedThreads.has(row.threadId)) continue;
        seenSharedThreads.add(row.threadId);
        sharedWithMe.push({
          scope: "THREAD",
          projectId: row.projectId,
          threadId: row.threadId,
          artifactKey: null,
          artifactKind: null,
          title: row.title,
          role: row.role,
          owner: this.getProfile(row.projectOwnerSub, "OWNER"),
        });
      }
    }

    const viewableThreads = await this.fga.listObjects(fgaUser(actorSub), "can_view", "thread");
    for (const obj of viewableThreads) {
      const threadId = obj.slice("thread:".length);
      if (seenSharedThreads.has(threadId)) continue;
      const meta = this.threadMeta.get(threadId) ?? (await this.ensureThreadHydrated(threadId, auth));
      if (!meta || meta.ownerSub === actorSub) continue;
      const access = await this.getConversationAccess(actorSub, threadId, null, auth);
      if (access.role === "NONE" || access.role === "OWNER") continue;
      seenSharedThreads.add(threadId);
      sharedWithMe.push({
        scope: "THREAD",
        projectId: meta.projectId,
        threadId,
        artifactKey: null,
        artifactKind: null,
        title: meta.title,
        role: access.role,
        owner: this.getProfile(meta.ownerSub, "OWNER"),
      });
    }

    return { owned, sharedWithMe };
  }

  private deliverLocalThreadEvent(stamped: AuthoringThreadBroadcastEvent): void {
    const log = this.recentEventsByThread.get(stamped.threadId) ?? [];
    log.push(stamped);
    if (log.length > 200) log.splice(0, log.length - 200);
    this.recentEventsByThread.set(stamped.threadId, log);

    const listeners = this.threadEventListeners.get(stamped.threadId);
    if (!listeners) return;
    for (const listener of listeners) {
      try {
        listener(stamped);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  publishThreadEvent(event: AuthoringThreadBroadcastEvent): AuthoringThreadBroadcastEvent {
    const nextSeq = (this.eventSeqByThread.get(event.threadId) ?? 0) + 1;
    this.eventSeqByThread.set(event.threadId, nextSeq);
    const stamped: AuthoringThreadBroadcastEvent = { ...event, seq: nextSeq };
    this.deliverLocalThreadEvent(stamped);
    this.persistence?.eventBus?.publish(event.threadId, this.instanceId, stamped);
    return stamped;
  }

  getThreadEventsSince(threadId: string, afterSeq: number): AuthoringThreadBroadcastEvent[] {
    const log = this.recentEventsByThread.get(threadId) ?? [];
    return log.filter((e) => (e.seq ?? 0) > afterSeq);
  }

  setActiveRunOwner(threadId: string, ownerSub: string | null): void {
    if (ownerSub) this.activeRunOwnerByThread.set(threadId, ownerSub);
    else this.activeRunOwnerByThread.delete(threadId);
    void Promise.resolve(this.persistence?.eventBus?.setActiveRunOwner?.(threadId, ownerSub)).catch(
      () => undefined
    );
  }

  getActiveRunOwner(threadId: string): string | null {
    return this.activeRunOwnerByThread.get(threadId) ?? null;
  }

  async getActiveRunOwnerAsync(threadId: string): Promise<string | null> {
    const local = this.activeRunOwnerByThread.get(threadId);
    if (local) return local;
    const remote = await this.persistence?.eventBus?.getActiveRunOwner?.(threadId);
    return remote ?? null;
  }

  subscribeThreadEvents(
    threadId: string,
    signal?: AbortSignal
  ): AsyncGenerator<AuthoringThreadBroadcastEvent> {
    const queue: AuthoringThreadBroadcastEvent[] = [];
    let notify: (() => void) | null = null;
    const listener = (evt: AuthoringThreadBroadcastEvent) => {
      queue.push(evt);
      notify?.();
      notify = null;
    };
    let set = this.threadEventListeners.get(threadId);
    if (!set) {
      set = new Set();
      this.threadEventListeners.set(threadId, set);
    }
    set.add(listener);

    const unsubRemote = this.persistence?.eventBus?.subscribe(
      threadId,
      this.instanceId,
      (remoteEvt) => {
        this.deliverLocalThreadEvent(remoteEvt);
      }
    );

    const onAbort = () => {
      notify?.();
      notify = null;
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      unsubRemote?.();
      set?.delete(listener);
      if (set && set.size === 0) this.threadEventListeners.delete(threadId);
      signal?.removeEventListener("abort", onAbort);
    };

    return (async function* () {
      try {
        while (!signal?.aborted) {
          if (queue.length > 0) {
            yield queue.shift()!;
            continue;
          }
          await new Promise<void>((resolve) => {
            notify = resolve;
          });
        }
      } finally {
        cleanup();
      }
    })();
  }

  listNotifications(userSub: string): AuthoringNotificationRecord[] {
    return [...(this.notificationsByUser.get(userSub) ?? [])];
  }

  unreadNotificationCount(userSub: string): number {
    return (this.notificationsByUser.get(userSub) ?? []).filter((n) => n.readAt === null).length;
  }

  markNotificationRead(userSub: string, notificationId: string): boolean {
    const list = this.notificationsByUser.get(userSub);
    if (!list) return false;
    const target = list.find((n) => n.id === notificationId);
    if (!target) return false;
    if (!target.readAt) target.readAt = new Date().toISOString();
    return true;
  }

  async claimProposal(
    actorSub: string,
    threadId: string,
    proposalId: string
  ): Promise<{ claimed: boolean; claimedBySub: string }> {
    const access = await this.getConversationAccess(actorSub, threadId);
    if (!access.canEdit) {
      throw new Error("FORBIDDEN: Only editors or the owner can apply staged proposals.");
    }
    const key = `${threadId}:${proposalId}`;
    const existing = this.claimedProposals.get(key);
    if (existing) {
      return { claimed: false, claimedBySub: existing.claimedBySub };
    }
    this.claimedProposals.set(key, {
      claimedBySub: actorSub,
      claimedAt: new Date().toISOString(),
    });
    this.publishThreadEvent({
      type: "PROPOSAL_RESOLVED",
      threadId,
      actorSub,
      proposalId,
      timestamp: new Date().toISOString(),
    });
    return { claimed: true, claimedBySub: actorSub };
  }

  promoteMessageAttachment(params: {
    ownerSub: string;
    projectId: string;
    threadId: string;
    messageId: string;
    sourcePath: string;
    displayName: string;
    mediaType: string;
  }): SharedMessageAttachmentRecord {
    const record: SharedMessageAttachmentRecord = {
      id: randomUUID(),
      ownerSub: params.ownerSub,
      projectId: params.projectId,
      threadId: params.threadId,
      messageId: params.messageId,
      sourcePath: params.sourcePath,
      displayName: params.displayName,
      mediaType: params.mediaType,
      createdAt: new Date().toISOString(),
    };
    this.sharedAttachmentsById.set(record.id, record);
    return record;
  }

  async resolveSharedAttachment(
    callerSub: string | null | undefined,
    attachmentId: string,
    shareToken?: string | null
  ): Promise<SharedMessageAttachmentRecord | null> {
    const record = this.sharedAttachmentsById.get(attachmentId);
    if (!record) return null;
    const access = await this.getConversationAccess(callerSub, record.threadId, shareToken);
    if (!access.canView) {
      throw new Error("FORBIDDEN: You do not have access to this attachment.");
    }
    return record;
  }

  purgeMessageAttachments(threadId: string, messageIds: string[]): number {
    const idSet = new Set(messageIds);
    let purged = 0;
    for (const [id, rec] of this.sharedAttachmentsById.entries()) {
      if (rec.threadId === threadId && idSet.has(rec.messageId)) {
        this.sharedAttachmentsById.delete(id);
        purged++;
      }
    }
    return purged;
  }
}

const SHARED_SERVICE_SYMBOL = Symbol.for("spellsource.authoringSharingService");

export function getAuthoringSharingService(): AuthoringSharingService {
  const g = globalThis as Record<symbol, AuthoringSharingService | undefined>;
  if (!g[SHARED_SERVICE_SYMBOL]) {
    g[SHARED_SERVICE_SYMBOL] = new AuthoringSharingService(
      getAuthoringOpenFgaClient(),
      createGraphQLSharingPersistenceAdapter()
    );
  }
  return g[SHARED_SERVICE_SYMBOL]!;
}

export function setAuthoringSharingServiceForTests(svc: AuthoringSharingService | null): void {
  const g = globalThis as Record<symbol, AuthoringSharingService | undefined>;
  if (svc) g[SHARED_SERVICE_SYMBOL] = svc;
  else delete g[SHARED_SERVICE_SYMBOL];
}
