import { randomBytes, randomUUID } from "node:crypto";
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

export interface SharingPersistenceAdapter {
  syncThreadMember?(params: {
    threadId: string;
    projectId: string;
    userSub: string;
    projectOwnerSub: string;
    role: "EDITOR" | "VIEWER";
    invitedBySub: string;
  }): Promise<void>;
  removeThreadMember?(params: { threadId: string; userSub: string }): Promise<void>;
  lookupCollaborator?(query: string): Promise<{
    userSub: string;
    username: string;
    displayName: string;
  } | null>;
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

export class AuthoringSharingService {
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

  async getConversationAccess(
    userSub: string | null | undefined,
    threadId: string,
    shareToken?: string | null
  ): Promise<AuthoringConversationAccess> {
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

    // Fallback: valid, non-revoked share token for this thread
    if (shareToken) {
      const link = this.resolveShareLink(shareToken);
      if (link && link.scope === "THREAD" && link.threadId === threadId) {
        if (link.role === "VIEWER" && (!link.requiresAuth || Boolean(userSub))) {
          return {
            role: "VIEWER",
            canView: true,
            canEdit: false,
            canManageSharing: false,
            canDeleteAnyMessage: false,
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
  }): Promise<boolean> {
    const access = await this.getConversationAccess(params.actorSub, params.threadId);
    if (!access.canView) return false;
    if (access.canDeleteAnyMessage) return true;
    // Editors may delete their own message, never rewind the whole conversation or delete someone else's.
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
  }): Promise<AuthoringShareSummary> {
    const access = await this.getConversationAccess(params.actorSub, params.threadId);
    if (!access.canManageSharing) {
      throw new Error("FORBIDDEN: Only the owner can manage sharing for this conversation.");
    }
    if ((params.targetUsername || params.targetDisplayName) && !this.profiles.has(params.targetUserSub)) {
      this.registerProfile(
        params.targetUserSub,
        params.targetUsername ?? params.targetUserSub,
        params.targetDisplayName
      );
    }

    const obj = fgaThread(params.threadId);
    const target = fgaUser(params.targetUserSub);
    const oppositeRelation = params.role === "EDITOR" ? "viewer" : "editor";
    const nextRelation = params.role === "EDITOR" ? "editor" : "viewer";
    await this.fga.writeTuples(
      [{ user: target, relation: nextRelation, object: obj }],
      [{ user: target, relation: oppositeRelation, object: obj }]
    );

    const meta = this.threadMeta.get(params.threadId);
    await this.persistence?.syncThreadMember?.({
      threadId: params.threadId,
      projectId: params.projectId,
      userSub: params.targetUserSub,
      projectOwnerSub: meta?.ownerSub ?? params.actorSub,
      role: params.role,
      invitedBySub: params.actorSub,
    });

    this.publishThreadEvent({
      type: "ACCESS_CHANGED",
      threadId: params.threadId,
      actorSub: params.actorSub,
      targetUserSub: params.targetUserSub,
      newRole: params.role,
      timestamp: new Date().toISOString(),
    });
    if (params.targetUserSub !== params.actorSub) {
      const actorProfile = this.getProfile(params.actorSub, "OWNER");
      const list = this.notificationsByUser.get(params.targetUserSub) ?? [];
      list.unshift({
        id: randomUUID(),
        recipientSub: params.targetUserSub,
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
      this.notificationsByUser.set(params.targetUserSub, list.slice(0, 100));
    }
    return this.getThreadShareSummary(params.actorSub, params.threadId);
  }

  async removeCollaborator(params: {
    actorSub: string;
    threadId: string;
    targetUserSub: string;
  }): Promise<AuthoringShareSummary> {
    const access = await this.getConversationAccess(params.actorSub, params.threadId);
    if (!access.canManageSharing && params.actorSub !== params.targetUserSub) {
      throw new Error("FORBIDDEN: Only the owner can remove collaborators.");
    }
    const obj = fgaThread(params.threadId);
    const target = fgaUser(params.targetUserSub);
    await this.fga.writeTuples([], [
      { user: target, relation: "viewer", object: obj },
      { user: target, relation: "editor", object: obj },
    ]);
    await this.persistence?.removeThreadMember?.({
      threadId: params.threadId,
      userSub: params.targetUserSub,
    });
    this.publishThreadEvent({
      type: "ACCESS_CHANGED",
      threadId: params.threadId,
      actorSub: params.actorSub,
      targetUserSub: params.targetUserSub,
      newRole: "NONE",
      timestamp: new Date().toISOString(),
    });
    return this.getThreadShareSummary(params.actorSub, params.threadId);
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
  }): Promise<AuthoringShareLinkRecord> {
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

    const canManage = await this.fga.check({
      user: fgaUser(params.actorSub),
      relation: "can_manage_sharing",
      object: targetObj,
    });
    if (!canManage) {
      throw new Error("FORBIDDEN: Only the owner can create share links.");
    }

    // Editor links ALWAYS require sign-in for zero-trust attribution & per-user sandboxes.
    const requiresAuth = params.role === "EDITOR" ? true : Boolean(params.requiresAuth);

    // Find existing active link for this exact scope/target unless rotating.
    let existing: AuthoringShareLinkRecord | undefined;
    for (const l of this.linksById.values()) {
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
      existing.revokedAt = new Date().toISOString();
      this.linksByToken.delete(existing.token);
      existing = undefined;
    }

    const now = new Date().toISOString();
    const record: AuthoringShareLinkRecord = existing
      ? {
          ...existing,
          role: params.role,
          requiresAuth,
          title: params.title?.trim() || existing.title,
        }
      : {
          id: `link-${randomBytes(8).toString("hex")}`,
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

    this.linksById.set(record.id, record);
    this.linksByToken.set(record.token, record);

    // Sync public wildcard viewer tuple in OpenFGA when anonymous viewing is enabled
    if (record.role === "VIEWER" && !record.requiresAuth) {
      await this.fga.writeTuples([{ user: "user:*", relation: "viewer", object: targetObj }]);
    } else {
      await this.fga.writeTuples([], [{ user: "user:*", relation: "viewer", object: targetObj }]);
    }

    return record;
  }

  async revokeShareLink(actorSub: string, linkId: string): Promise<boolean> {
    const link = this.linksById.get(linkId);
    if (!link || link.revokedAt) return false;
    if (link.createdBySub !== actorSub) {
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
    link.revokedAt = new Date().toISOString();
    this.linksByToken.delete(link.token);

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

  async acceptShareLink(params: {
    userSub: string;
    username?: string;
    displayName?: string;
    token: string;
  }): Promise<{
    link: AuthoringShareLinkRecord;
    role: AuthoringAccessRole;
  }> {
    if (!params.userSub || !params.userSub.trim()) {
      throw new Error("UNAUTHENTICATED: Sign in required to accept a share link.");
    }
    const link = this.resolveShareLink(params.token);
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
    await this.fga.writeTuples([
      { user: fgaUser(params.userSub), relation, object: targetObj },
    ]);

    if (link.scope === "THREAD" && link.threadId) {
      const meta = this.threadMeta.get(link.threadId);
      await this.persistence?.syncThreadMember?.({
        threadId: link.threadId,
        projectId: link.projectId,
        userSub: params.userSub,
        projectOwnerSub: meta?.ownerSub ?? link.createdBySub,
        role: link.role,
        invitedBySub: link.createdBySub,
      });
    }

    return { link, role: link.role };
  }

  async getThreadParticipants(threadId: string): Promise<AuthoringParticipantProfile[]> {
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

  async getThreadShareSummary(actorSub: string, threadId: string): Promise<AuthoringShareSummary> {
    const access = await this.getConversationAccess(actorSub, threadId);
    if (!access.canView) {
      throw new Error("NOT_FOUND: Conversation not found.");
    }
    const meta = this.threadMeta.get(threadId);
    const participants = await this.getThreadParticipants(threadId);
    const links = access.canManageSharing
      ? [...this.linksById.values()].filter(
          (l) => !l.revokedAt && l.scope === "THREAD" && l.threadId === threadId
        )
      : [];
    return {
      scope: "THREAD",
      projectId: meta?.projectId ?? "",
      threadId,
      artifactKey: null,
      artifactKind: null,
      title: meta?.title ?? "Conversation",
      ownerSub: meta?.ownerSub ?? actorSub,
      participants,
      links,
    };
  }

  async listAllManagedShares(actorSub: string): Promise<AuthoringManagedShares> {
    const owned: AuthoringShareSummary[] = [];
    const seenKeys = new Set<string>();

    // 1. Owned threads with collaborators or active links
    for (const [threadId, meta] of this.threadMeta.entries()) {
      if (meta.ownerSub !== actorSub) continue;
      const participants = await this.getThreadParticipants(threadId);
      const links = [...this.linksById.values()].filter(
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
    for (const link of this.linksById.values()) {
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
    const viewableThreads = await this.fga.listObjects(fgaUser(actorSub), "can_view", "thread");
    const sharedWithMe: AuthoringManagedShares["sharedWithMe"] = [];
    for (const obj of viewableThreads) {
      const threadId = obj.slice("thread:".length);
      const meta = this.threadMeta.get(threadId);
      if (!meta || meta.ownerSub === actorSub) continue;
      const access = await this.getConversationAccess(actorSub, threadId);
      if (access.role === "NONE" || access.role === "OWNER") continue;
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

  publishThreadEvent(event: AuthoringThreadBroadcastEvent): AuthoringThreadBroadcastEvent {
    const nextSeq = (this.eventSeqByThread.get(event.threadId) ?? 0) + 1;
    this.eventSeqByThread.set(event.threadId, nextSeq);
    const stamped: AuthoringThreadBroadcastEvent = { ...event, seq: nextSeq };
    const log = this.recentEventsByThread.get(event.threadId) ?? [];
    log.push(stamped);
    if (log.length > 200) log.splice(0, log.length - 200);
    this.recentEventsByThread.set(event.threadId, log);

    const listeners = this.threadEventListeners.get(event.threadId);
    if (!listeners) return stamped;
    for (const listener of listeners) {
      try {
        listener(stamped);
      } catch {
        // Isolate subscriber errors
      }
    }
    return stamped;
  }

  getThreadEventsSince(threadId: string, afterSeq: number): AuthoringThreadBroadcastEvent[] {
    const log = this.recentEventsByThread.get(threadId) ?? [];
    return log.filter((e) => (e.seq ?? 0) > afterSeq);
  }

  setActiveRunOwner(threadId: string, ownerSub: string | null): void {
    if (ownerSub) this.activeRunOwnerByThread.set(threadId, ownerSub);
    else this.activeRunOwnerByThread.delete(threadId);
  }

  getActiveRunOwner(threadId: string): string | null {
    return this.activeRunOwnerByThread.get(threadId) ?? null;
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

    const onAbort = () => {
      notify?.();
      notify = null;
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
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
    g[SHARED_SERVICE_SYMBOL] = new AuthoringSharingService(getAuthoringOpenFgaClient());
  }
  return g[SHARED_SERVICE_SYMBOL]!;
}

export function setAuthoringSharingServiceForTests(svc: AuthoringSharingService | null): void {
  const g = globalThis as Record<symbol, AuthoringSharingService | undefined>;
  if (svc) g[SHARED_SERVICE_SYMBOL] = svc;
  else delete g[SHARED_SERVICE_SYMBOL];
}
