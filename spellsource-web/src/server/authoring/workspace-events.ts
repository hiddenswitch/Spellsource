import { randomUUID } from "node:crypto";
import { trace as otelTrace } from "@opentelemetry/api";
import type Redis from "ioredis";
import { getOptionalRedisClient } from "../../lib/redis-client";
import type {
  AuthoringChatThreadRecord,
  AuthoringGraphQLDataClient,
} from "./graphql-data-client";
import type {
  AuthoringGameSnapshot,
  AuthoringProject,
  AuthoringRevision,
} from "../../lib/authoring-types";
import { getAuthoringSharingService } from "./sharing-service";

export interface NormalizedAuthoringRevision {
  id: string;
  projectId: string;
  revisionNumber: number;
  parentRevisionId: string | null;
  source: string;
  summary: string;
  cardsMapJson: string;
  testsMapJson: string;
  encounterSpecJson: string | null;
  createdAt: string;
}

export interface NormalizedAuthoringThreadSummary {
  id: string;
  projectId: string;
  projectTitle: string | null;
  createdBySub: string;
  title: string;
  activeRevisionId: string | null;
  activeSessionId: string | null;
  badgesJson: string;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NormalizedAuthoringSnapshotSummary {
  id: string;
  projectId: string;
  pinnedRevisionId: string;
  label: string;
  snapshotJson: string;
  createdAt: string;
}

export interface NormalizedAuthoringProject {
  id: string;
  ownerSub: string;
  title: string;
  scope: string;
  isShared: boolean;
  sharedCardKey: string | null;
  defaultStyleSheetArtHash: string | null;
  defaultPaletteHexes: string[];
  headRevisionId: string;
  headRevision: NormalizedAuthoringRevision | null;
  revisions: NormalizedAuthoringRevision[];
  chatThread: NormalizedAuthoringThreadSummary | null;
  threads: NormalizedAuthoringThreadSummary[];
  snapshots: NormalizedAuthoringSnapshotSummary[];
  createdAt: string;
  updatedAt: string;
}

export interface NormalizedAuthoringArtReviewState {
  id: string;
  projectId: string;
  threadId: string;
  revisionId: string;
  activeReviewJson: string | null;
  appliedProposalIds: string[];
}

export interface NormalizedAuthoringPendingChangeItem {
  id: string;
  cardKey: string;
  title: string;
  category: string;
  summary: string;
  thumbnailUrl: string | null;
  cardDescJson: string | null;
  proposalSource: string | null;
  bespritedVersionId: string | null;
  effectHierarchyJson: string | null;
  messageId: string | null;
  toolCallId: string | null;
}

export interface NormalizedAuthoringPendingChangesState {
  id: string;
  projectId: string;
  threadId: string | null;
  revisionId: string | null;
  count: number;
  items: NormalizedAuthoringPendingChangeItem[];
}

export interface AuthoringWorkspaceEventPayload {
  type:
    | "REVISION_UPDATED"
    | "ART_REVIEW_UPDATED"
    | "PENDING_CHANGES_UPDATED"
    | "BESPRITED_SAVED"
    | "THREAD_UPDATED"
    | "SNAPSHOT_SAVED"
    | "PROJECT_UPDATED";
  projectId: string;
  threadId?: string | null;
  revisionId?: string | null;
  actorSub?: string | null;
  timestamp: string;
  project?: NormalizedAuthoringProject | null;
  artReview?: NormalizedAuthoringArtReviewState | null;
  pendingChanges?: NormalizedAuthoringPendingChangesState | null;
}

export interface AuthoringConversationsEventPayload {
  type: "UPSERTED" | "ARCHIVED";
  thread?: NormalizedAuthoringThreadSummary | null;
  removedThreadId?: string | null;
  timestamp: string;
}

export function normalizeRevision(
  rev: AuthoringRevision | null | undefined,
  fallbackProjectId = ""
): NormalizedAuthoringRevision | null {
  if (!rev) return null;
  return {
    id: rev.id,
    projectId: rev.projectId || fallbackProjectId,
    revisionNumber: rev.revisionNumber ?? 1,
    parentRevisionId: rev.parentRevisionId ?? null,
    source: rev.source ?? "USER_EDIT",
    summary: rev.summary ?? "",
    cardsMapJson: JSON.stringify(rev.cardsMap ?? {}),
    testsMapJson: JSON.stringify(rev.testsMap ?? {}),
    encounterSpecJson: rev.encounterSpec ? JSON.stringify(rev.encounterSpec) : null,
    createdAt: rev.createdAt ?? new Date().toISOString(),
  };
}

export function normalizeThreadSummary(
  thread:
    | (Partial<AuthoringChatThreadRecord> & {
        id: string;
        projectId?: string;
        projectTitle?: string | null;
      })
    | null
    | undefined,
  projectTitleHint?: string | null,
  projectIdHint?: string
): NormalizedAuthoringThreadSummary | null {
  if (!thread) return null;
  return {
    id: thread.id,
    projectId: thread.projectId ?? projectIdHint ?? "",
    projectTitle: thread.projectTitle ?? projectTitleHint ?? null,
    createdBySub: thread.createdBySub ?? "",
    title: thread.title ?? "New chat",
    activeRevisionId: thread.activeRevisionId ?? null,
    activeSessionId: thread.activeSessionId ?? null,
    badgesJson: JSON.stringify(thread.generationContextJson?.badges ?? {}),
    isArchived: Boolean(thread.isArchived),
    createdAt: thread.createdAt ?? new Date().toISOString(),
    updatedAt: thread.updatedAt ?? thread.createdAt ?? new Date().toISOString(),
  };
}

export function normalizeSnapshotSummary(
  snap: AuthoringGameSnapshot
): NormalizedAuthoringSnapshotSummary {
  return {
    id: snap.id,
    projectId: snap.projectId,
    pinnedRevisionId: snap.pinnedRevisionId,
    label: snap.label ?? "Saved Board Snapshot",
    snapshotJson: JSON.stringify(snap),
    createdAt: snap.createdAt ?? new Date().toISOString(),
  };
}

export function normalizeProject(
  project:
    | (AuthoringProject & {
        threads?: Array<Partial<AuthoringChatThreadRecord> & { id: string }>;
      })
    | null
    | undefined,
  snapshots: AuthoringGameSnapshot[] = []
): NormalizedAuthoringProject | null {
  if (!project) return null;
  const headRevision = normalizeRevision(project.headRevision, project.id);
  const revisions = (project.revisions ?? [])
    .map((r) => normalizeRevision(r, project.id))
    .filter((r): r is NormalizedAuthoringRevision => Boolean(r));
  if (headRevision && !revisions.some((r) => r.id === headRevision.id)) {
    revisions.unshift(headRevision);
  }
  const chatThread = normalizeThreadSummary(
    project.chatThread as (Partial<AuthoringChatThreadRecord> & { id: string }) | undefined,
    project.title,
    project.id
  );
  const threads = (project.threads ?? [])
    .map((t) => normalizeThreadSummary(t, project.title, project.id))
    .filter((t): t is NormalizedAuthoringThreadSummary => Boolean(t));
  if (chatThread && !threads.some((t) => t.id === chatThread.id)) {
    threads.unshift(chatThread);
  }
  return {
    id: project.id,
    ownerSub: project.ownerSub,
    title: project.title,
    scope: project.scope ?? "SINGLE_CARD",
    isShared: Boolean(project.isShared),
    sharedCardKey: project.sharedCardKey ?? null,
    defaultStyleSheetArtHash: project.defaultStyleSheetArtHash ?? null,
    defaultPaletteHexes: project.defaultPaletteHexes ?? [],
    headRevisionId: project.headRevisionId ?? headRevision?.id ?? "",
    headRevision,
    revisions,
    chatThread,
    threads,
    snapshots: snapshots.map(normalizeSnapshotSummary),
    createdAt: project.createdAt ?? new Date().toISOString(),
    updatedAt: project.updatedAt ?? project.createdAt ?? new Date().toISOString(),
  };
}

const WORKSPACE_CHANNEL_PREFIX = "workshop:ws-events:project:";
const USER_CONV_CHANNEL_PREFIX = "workshop:ws-events:user:";

type WorkspaceListener = (event: AuthoringWorkspaceEventPayload) => void;
type ConversationsListener = (event: AuthoringConversationsEventPayload) => void;

class AuthoringRealtimeEventBus {
  private readonly instanceId = randomUUID();
  private readonly workspaceListeners = new Map<string, Set<WorkspaceListener>>();
  private readonly conversationListeners = new Map<string, Set<ConversationsListener>>();
  private subClient: Redis | null = null;
  private subReady = false;
  private readonly subscribedChannels = new Set<string>();

  private ensureRedisSubscriber(): Redis | null {
    if (
      process.env.JEST_WORKER_ID &&
      process.env.AUTHORING_ENABLE_REDIS_IN_JEST !== "1"
    ) {
      return null;
    }
    if (this.subReady) return this.subClient;
    this.subReady = true;
    const base = getOptionalRedisClient("chat");
    if (!base || typeof base.duplicate !== "function") return null;
    try {
      const sub = base.duplicate({ lazyConnect: true });
      sub.on("error", () => undefined);
      sub.on("message", (channel: string, raw: string) => {
        try {
          const parsed = JSON.parse(raw) as {
            originInstanceId?: string;
            payload?: unknown;
          };
          if (!parsed || parsed.originInstanceId === this.instanceId || !parsed.payload) {
            return;
          }
          if (channel.startsWith(WORKSPACE_CHANNEL_PREFIX)) {
            const projectId = channel.slice(WORKSPACE_CHANNEL_PREFIX.length);
            this.deliverLocalWorkspace(
              projectId,
              parsed.payload as AuthoringWorkspaceEventPayload
            );
          } else if (channel.startsWith(USER_CONV_CHANNEL_PREFIX)) {
            const userSub = channel.slice(USER_CONV_CHANNEL_PREFIX.length);
            this.deliverLocalConversations(
              userSub,
              parsed.payload as AuthoringConversationsEventPayload
            );
          }
        } catch {
          // Ignore malformed pubsub frames
        }
      });
      this.subClient = sub;
      return sub;
    } catch {
      return null;
    }
  }

  private subscribeRedisChannel(channel: string): void {
    if (this.subscribedChannels.has(channel)) return;
    const sub = this.ensureRedisSubscriber();
    if (!sub) return;
    this.subscribedChannels.add(channel);
    void sub.subscribe(channel).catch(() => {
      this.subscribedChannels.delete(channel);
    });
  }

  private publishRedisChannel(channel: string, payload: unknown): void {
    if (
      process.env.JEST_WORKER_ID &&
      process.env.AUTHORING_ENABLE_REDIS_IN_JEST !== "1"
    ) {
      return;
    }
    const pub = getOptionalRedisClient("chat");
    if (!pub || typeof pub.publish !== "function") return;
    const frame = JSON.stringify({
      originInstanceId: this.instanceId,
      payload,
    });
    void pub.publish(channel, frame).catch(() => undefined);
  }

  private deliverLocalWorkspace(
    projectId: string,
    event: AuthoringWorkspaceEventPayload
  ): void {
    const set = this.workspaceListeners.get(projectId);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(event);
      } catch {
        // Ignore individual listener errors
      }
    }
  }

  private deliverLocalConversations(
    userSub: string,
    event: AuthoringConversationsEventPayload
  ): void {
    const set = this.conversationListeners.get(userSub);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(event);
      } catch {
        // Ignore individual listener errors
      }
    }
  }

  publishWorkspace(event: AuthoringWorkspaceEventPayload): void {
    const tracer = otelTrace.getTracer("spellsource.authoring.events");
    const span = tracer.startSpan("authoring.events.publish_workspace", {
      attributes: {
        "spellsource.project_id": event.projectId,
        "spellsource.event_type": event.type,
      },
    });
    try {
      this.deliverLocalWorkspace(event.projectId, event);
      this.publishRedisChannel(`${WORKSPACE_CHANNEL_PREFIX}${event.projectId}`, event);
    } finally {
      span.end();
    }
  }

  publishConversations(
    userSubs: Iterable<string>,
    event: AuthoringConversationsEventPayload
  ): void {
    const unique = new Set<string>();
    for (const sub of userSubs) {
      if (sub && sub.trim()) unique.add(sub.trim());
    }
    if (unique.size === 0) return;
    const tracer = otelTrace.getTracer("spellsource.authoring.events");
    const span = tracer.startSpan("authoring.events.publish_conversations", {
      attributes: {
        "spellsource.event_type": event.type,
        "spellsource.recipient_count": unique.size,
      },
    });
    try {
      for (const sub of unique) {
        this.deliverLocalConversations(sub, event);
        this.publishRedisChannel(`${USER_CONV_CHANNEL_PREFIX}${sub}`, event);
      }
    } finally {
      span.end();
    }
  }

  private subscribeChannelMap<T>(
    listenersMap: Map<string, Set<(event: T) => void>>,
    key: string,
    redisChannel: string,
    signal?: AbortSignal
  ): AsyncGenerator<T> {
    const queue: T[] = [];
    let wake: (() => void) | null = null;
    const listener = (evt: T) => {
      queue.push(evt);
      wake?.();
      wake = null;
    };
    let set = listenersMap.get(key);
    if (!set) {
      set = new Set();
      listenersMap.set(key, set);
    }
    set.add(listener);
    this.subscribeRedisChannel(redisChannel);

    const onAbort = () => {
      wake?.();
      wake = null;
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    return (async function* () {
      try {
        while (!signal?.aborted) {
          while (queue.length > 0) {
            yield queue.shift()!;
          }
          if (signal?.aborted) break;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      } finally {
        signal?.removeEventListener("abort", onAbort);
        const current = listenersMap.get(key);
        current?.delete(listener);
        if (current && current.size === 0) {
          listenersMap.delete(key);
        }
      }
    })();
  }

  subscribeWorkspace(
    projectId: string,
    signal?: AbortSignal
  ): AsyncGenerator<AuthoringWorkspaceEventPayload> {
    return this.subscribeChannelMap(
      this.workspaceListeners,
      projectId,
      `${WORKSPACE_CHANNEL_PREFIX}${projectId}`,
      signal
    );
  }

  subscribeConversations(
    userSub: string,
    signal?: AbortSignal
  ): AsyncGenerator<AuthoringConversationsEventPayload> {
    return this.subscribeChannelMap(
      this.conversationListeners,
      userSub,
      `${USER_CONV_CHANNEL_PREFIX}${userSub}`,
      signal
    );
  }
}

const BUS_SYMBOL = Symbol.for("spellsource.authoringRealtimeEventBus");

export function getAuthoringRealtimeEventBus(): AuthoringRealtimeEventBus {
  const g = globalThis as unknown as Record<symbol, AuthoringRealtimeEventBus | undefined>;
  if (!g[BUS_SYMBOL]) {
    g[BUS_SYMBOL] = new AuthoringRealtimeEventBus();
  }
  return g[BUS_SYMBOL]!;
}

export async function broadcastProjectRefresh(params: {
  gqlClient: Pick<AuthoringGraphQLDataClient, "getProject"> &
    Partial<Pick<AuthoringGraphQLDataClient, "listSnapshots">>;
  projectId: string;
  type?: AuthoringWorkspaceEventPayload["type"];
  threadId?: string | null;
  actorSub?: string | null;
  artReview?: NormalizedAuthoringArtReviewState | null;
  pendingChanges?: NormalizedAuthoringPendingChangesState | null;
}): Promise<NormalizedAuthoringProject | null> {
  const [rawProject, rawSnapshots] = await Promise.all([
    params.gqlClient.getProject(params.projectId).catch(() => null),
    typeof params.gqlClient.listSnapshots === "function"
      ? params.gqlClient.listSnapshots(params.projectId).catch(() => [])
      : Promise.resolve([]),
  ]);
  const normalized = normalizeProject(rawProject, rawSnapshots);
  getAuthoringRealtimeEventBus().publishWorkspace({
    type: params.type ?? "REVISION_UPDATED",
    projectId: params.projectId,
    threadId: params.threadId ?? null,
    revisionId: normalized?.headRevisionId ?? null,
    actorSub: params.actorSub ?? null,
    timestamp: new Date().toISOString(),
    project: normalized,
    artReview: params.artReview ?? null,
    pendingChanges: params.pendingChanges ?? null,
  });
  return normalized;
}

export async function broadcastConversationChange(params: {
  actorSub: string;
  thread?: NormalizedAuthoringThreadSummary | null;
  removedThreadId?: string | null;
  type: "UPSERTED" | "ARCHIVED";
}): Promise<void> {
  const recipients = new Set<string>([params.actorSub]);
  if (params.thread?.createdBySub) {
    recipients.add(params.thread.createdBySub);
  }
  const threadId = params.thread?.id ?? params.removedThreadId;
  if (threadId) {
    try {
      const participants = await getAuthoringSharingService().getThreadParticipants(threadId);
      for (const p of participants) {
        if (p.userSub) recipients.add(p.userSub);
      }
    } catch {
      // Ignore FGA lookup errors during broadcast
    }
  }
  getAuthoringRealtimeEventBus().publishConversations(recipients, {
    type: params.type,
    thread: params.thread ?? null,
    removedThreadId: params.removedThreadId ?? null,
    timestamp: new Date().toISOString(),
  });
}
