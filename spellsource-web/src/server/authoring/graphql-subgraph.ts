import type { IncomingMessage, ServerResponse } from "node:http";
import {
  context as otelContext,
  propagation as otelPropagation,
  SpanKind,
  SpanStatusCode,
  trace as otelTrace,
} from "@opentelemetry/api";
import {
  GraphQLBoolean,
  GraphQLFloat,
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
import { executeAuthoringArtReview } from "./art-review-service";
import {
  executeRevertAuthoringArtifactVersion,
  queryAuthoringArtifactHistory,
  queryAuthoringArtifactPreview,
  queryAuthoringArtifacts,
  queryWorkshopSearchPage,
} from "./artifacts-service";
import { ChatQueue } from "./chat-queue";
import {
  activeMessageId,
  followRun,
  loadConversation,
  stopActiveRun,
} from "./chat-runs";
import type { LaunchAuthoringChatParams } from "./chat-launcher";
import { AuthoringGraphQLDataClient } from "./graphql-data-client";
import { getAuthoringModelRegistry } from "./model-registry";
import {
  executePublishAuthoringPendingChanges,
  getAuthoringPendingChangesState,
} from "./pending-changes-service";
import {
  resolveAuthoringCallerAuth,
  type ResolvedAuthoringAuth,
} from "./request-auth";
import {
  computeDirectoryFingerprint,
  resolveAuthoringConfigDir,
  resolveAuthoringSkillsOverlayDir,
} from "./runtime-config";
import {
  getAuthoringSharingService,
  type AuthoringSharingService,
  type ArtifactKind,
  type ShareLinkRole,
  type ShareScope,
} from "./sharing-service";
import {
  executeMutateAuthoringBulkRecode,
  executeMutateAuthoringRogueRun,
  executeMutateAuthoringSharePlay,
  executeReportAuthoringClientError,
  executeRunAuthoringSandboxTests,
  executeSaveAuthoringBespritedWidget,
  executeUploadAuthoringArt,
  queryAuthoringRogueRun,
  queryAuthoringSharedCardPreview,
} from "./studio-tools-service";
import {
  broadcastConversationChange,
  getAuthoringRealtimeEventBus,
  normalizeThreadSummary,
} from "./workspace-events";
import {
  executeArchiveAuthoringThread,
  executeAuthoringProjectAction,
  executeCommitAuthoringProjectPatch,
  executeCreateAuthoringProject,
  executeCreateAuthoringThread,
  executeRenameAuthoringThread,
  executeSwitchAuthoringThread,
  queryAuthoringConversations,
  queryAuthoringProject,
  queryAuthoringProjects,
} from "./workspace-service";
import { listSpellsourceSkillsCatalog } from "../mastra/skills-catalog";

const DRAINING_SYMBOL = Symbol.for("spellsource.draining");
const ACTIVE_RUNS_SYMBOL = Symbol.for("spellsource.activeChatRuns");

export interface AuthoringGraphQLContext {
  auth: ResolvedAuthoringAuth | null;
}

export interface AuthoringSubgraphDeps {
  createDataClient?: (
    auth: ResolvedAuthoringAuth,
    options?: { allowAnonymous?: boolean }
  ) => Pick<
    AuthoringGraphQLDataClient,
    "canReadThread" | "getThreadMessages" | "upsertChatMessage"
  > &
    Partial<Pick<AuthoringGraphQLDataClient, "deleteOrRewindMessages">>;
  createQueue?: (threadId: string, userSub: string) => Pick<ChatQueue, "add" | "remove" | "list">;
  loadConversationFn?: typeof loadConversation;
  followRunFn?: typeof followRun;
  stopActiveRunFn?: typeof stopActiveRun;
  activeMessageIdFn?: typeof activeMessageId;
  launchChatTurnFn?: (params: LaunchAuthoringChatParams) => Promise<{ threadId: string; messageId: string }>;
  sharingService?: AuthoringSharingService;
  deleteOrRewindMessagesFn?: (params: {
    auth: ResolvedAuthoringAuth;
    threadId: string;
    messageId: string;
    rewind: boolean;
  }) => Promise<string[]>;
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
    ((auth: ResolvedAuthoringAuth, options?: { allowAnonymous?: boolean }) =>
      new AuthoringGraphQLDataClient(
        {
          userSub: auth.userSub,
          accessToken: auth.accessToken,
        },
        options
      ));
  const createQueue =
    deps.createQueue ?? ((threadId: string, userSub: string) => new ChatQueue(threadId, userSub));
  const loadConv = deps.loadConversationFn ?? loadConversation;
  const follow = deps.followRunFn ?? followRun;
  const stopRun = deps.stopActiveRunFn ?? stopActiveRun;
  const getActiveId = deps.activeMessageIdFn ?? activeMessageId;
  const launchChatTurn =
    deps.launchChatTurnFn ??
    (async (params: LaunchAuthoringChatParams) =>
      (await import("./chat-launcher")).launchAuthoringChatTurn(params));
  const sharing = deps.sharingService ?? getAuthoringSharingService();

  const AuthoringParticipantType = new GraphQLObjectType({
    name: "AuthoringParticipant",
    fields: {
      userSub: { type: new GraphQLNonNull(GraphQLID) },
      username: { type: new GraphQLNonNull(GraphQLString) },
      displayName: { type: new GraphQLNonNull(GraphQLString) },
      avatarInitials: { type: new GraphQLNonNull(GraphQLString) },
      avatarColor: { type: new GraphQLNonNull(GraphQLString) },
      role: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringShareLinkType = new GraphQLObjectType<
    {
      id: string;
      scope: string;
      projectId: string;
      threadId?: string | null;
      artifactKey?: string | null;
      artifactKind?: string | null;
      title: string;
      role: string;
      requiresAuth: boolean;
      createdBySub: string;
      createdAt: string;
      expiresAt?: string | null;
      participants?: Array<{
        userSub: string;
        username: string;
        displayName: string;
        avatarInitials: string;
        avatarColor: string;
        role: string;
      }>;
    },
    AuthoringGraphQLContext
  >({
    name: "AuthoringShareLink",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      scope: { type: new GraphQLNonNull(GraphQLString) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: GraphQLID },
      artifactKey: { type: GraphQLString },
      artifactKind: { type: GraphQLString },
      title: { type: new GraphQLNonNull(GraphQLString) },
      role: { type: new GraphQLNonNull(GraphQLString) },
      requiresAuth: { type: new GraphQLNonNull(GraphQLBoolean) },
      createdBySub: { type: new GraphQLNonNull(GraphQLID) },
      createdAt: { type: new GraphQLNonNull(GraphQLString) },
      expiresAt: { type: GraphQLString },
      participants: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringParticipantType))),
        resolve: async (link, _args, ctx) => {
          if (Array.isArray(link.participants) && link.participants.length > 0) {
            return link.participants;
          }
          if (link.scope === "THREAD" && link.threadId) {
            const list = await sharing.getThreadParticipants(link.threadId, ctx.auth);
            if (list.length > 0) return list;
          }
          return [sharing.getProfile(link.createdBySub, "OWNER")];
        },
      },
    },
  });

  const AuthoringShareSummaryType = new GraphQLObjectType({
    name: "AuthoringShareSummary",
    fields: {
      scope: { type: new GraphQLNonNull(GraphQLString) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: GraphQLID },
      artifactKey: { type: GraphQLString },
      artifactKind: { type: GraphQLString },
      title: { type: new GraphQLNonNull(GraphQLString) },
      ownerSub: { type: new GraphQLNonNull(GraphQLID) },
      participants: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringParticipantType))),
      },
      links: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringShareLinkType))),
      },
    },
  });

  const AuthoringSharedWithMeItemType = new GraphQLObjectType({
    name: "AuthoringSharedWithMeItem",
    fields: {
      scope: { type: new GraphQLNonNull(GraphQLString) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: GraphQLID },
      artifactKey: { type: GraphQLString },
      artifactKind: { type: GraphQLString },
      title: { type: new GraphQLNonNull(GraphQLString) },
      role: { type: new GraphQLNonNull(GraphQLString) },
      owner: { type: new GraphQLNonNull(AuthoringParticipantType) },
    },
  });

  const AuthoringManagedSharesType = new GraphQLObjectType({
    name: "AuthoringManagedShares",
    fields: {
      owned: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringShareSummaryType))),
      },
      sharedWithMe: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringSharedWithMeItemType))),
      },
    },
  });

  const AuthoringThreadEventType = new GraphQLObjectType({
    name: "AuthoringThreadEvent",
    fields: {
      type: { type: new GraphQLNonNull(GraphQLString) },
      threadId: { type: new GraphQLNonNull(GraphQLID) },
      actorSub: { type: GraphQLID },
      actorDisplayName: { type: GraphQLString },
      messageId: { type: GraphQLID },
      removedMessageIds: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(GraphQLID))),
      },
      timestamp: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const InviteAuthoringCollaboratorInput = new GraphQLInputObjectType({
    name: "InviteAuthoringCollaboratorInput",
    fields: {
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: new GraphQLNonNull(GraphQLID) },
      targetUserSub: { type: new GraphQLNonNull(GraphQLID) },
      targetUsername: { type: GraphQLString },
      targetDisplayName: { type: GraphQLString },
      role: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const UpsertAuthoringShareLinkInput = new GraphQLInputObjectType({
    name: "UpsertAuthoringShareLinkInput",
    fields: {
      scope: { type: new GraphQLNonNull(GraphQLString) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: GraphQLID },
      artifactKey: { type: GraphQLString },
      artifactKind: { type: GraphQLString },
      title: { type: GraphQLString },
      role: { type: new GraphQLNonNull(GraphQLString) },
      requiresAuth: { type: GraphQLBoolean },
      rotate: { type: GraphQLBoolean },
    },
  });

  async function resolveThreadAccess(
    auth: ResolvedAuthoringAuth | null,
    threadId: string,
    projectIdHint?: string | null
  ) {
    const fgaAccess = await sharing.getConversationAccess(
      auth?.userSub ?? null,
      threadId,
      auth
    );
    if (fgaAccess.canView) {
      const knownProjectId = sharing.getThreadProjectId(threadId);
      if (projectIdHint && knownProjectId && knownProjectId !== projectIdHint) {
        throw new Error("FORBIDDEN: Thread does not belong to the specified project.");
      }
      return fgaAccess;
    }
    if (auth && !auth.isGuest && sharing.getThreadOwnerSub(threadId) === null) {
      const client = createDataClient(auth) as ReturnType<typeof createDataClient> & {
        getThreadSharingMeta?: AuthoringGraphQLDataClient["getThreadSharingMeta"];
      };
      if (typeof client.getThreadSharingMeta === "function") {
        const meta = await client.getThreadSharingMeta(threadId).catch(() => undefined);
        if (meta !== undefined) {
          if (!meta) {
            return fgaAccess;
          }
          if (projectIdHint && meta.projectId !== projectIdHint) {
            throw new Error("FORBIDDEN: Thread does not belong to the specified project.");
          }
          await sharing.registerThreadOwnership({
            projectId: meta.projectId,
            threadId: meta.threadId,
            ownerSub: meta.ownerSub,
            title: meta.title,
          });
          return sharing.getConversationAccess(auth.userSub, threadId, auth);
        }
      }
      if (await client.canReadThread(threadId)) {
        const rows = await client.getThreadMessages(threadId);
        const isAuthorOrEmpty =
          rows.length === 0 || rows.some((r) => !r.authorSub || r.authorSub === auth.userSub);
        if (isAuthorOrEmpty) {
          return {
            role: "OWNER" as const,
            canView: true,
            canEdit: true,
            canManageSharing: true,
            canDeleteAnyMessage: true,
          };
        }
        return {
          role: "VIEWER" as const,
          canView: true,
          canEdit: false,
          canManageSharing: false,
          canDeleteAnyMessage: false,
        };
      }
    }
    return fgaAccess;
  }

  async function handleDeleteOrRewind(
    threadId: string,
    messageId: string,
    rewind: boolean,
    ctx: AuthoringGraphQLContext
  ): Promise<string[]> {
    const auth = requireAuth(ctx);
    await resolveThreadAccess(auth, threadId);
    const client = createDataClient(auth);
    const rows = await client.getThreadMessages(threadId);
    const targetIdx = rows.findIndex((m) => m.id === messageId);
    if (targetIdx < 0) {
      throw new Error("NOT_FOUND: Message not found in thread.");
    }
    const allowed = await sharing.canDeleteOrRewindMessage({
      actorSub: auth.userSub,
      threadId,
      messageAuthorSub: rows[targetIdx].authorSub,
      rewind,
      auth,
    });
    if (!allowed) {
      throw new Error(
        rewind
          ? "FORBIDDEN: Only the conversation owner can rewind this thread."
          : "FORBIDDEN: You do not have permission to delete this message."
      );
    }
    const removed = deps.deleteOrRewindMessagesFn
      ? await deps.deleteOrRewindMessagesFn({ auth, threadId, messageId, rewind })
      : typeof client.deleteOrRewindMessages === "function"
      ? await client.deleteOrRewindMessages(threadId, messageId, rewind)
      : rewind
      ? rows.slice(targetIdx).map((m) => m.id)
      : [messageId];
    sharing.purgeMessageAttachments(threadId, removed);
    sharing.publishThreadEvent({
      type: rewind ? "THREAD_REWOUND" : "MESSAGE_DELETED",
      threadId,
      actorSub: auth.userSub,
      messageId,
      removedMessageIds: removed,
      timestamp: new Date().toISOString(),
    });
    return removed;
  }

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
      accessRole: { type: new GraphQLNonNull(GraphQLString) },
      canEdit: { type: new GraphQLNonNull(GraphQLBoolean) },
      canManageSharing: { type: new GraphQLNonNull(GraphQLBoolean) },
      participants: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringParticipantType))),
      },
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

  const asFullDataClient = (auth: ResolvedAuthoringAuth): AuthoringGraphQLDataClient => {
    const candidate = createDataClient(auth) as unknown as AuthoringGraphQLDataClient;
    return typeof candidate.getProject === "function" ||
      typeof candidate.getSharedCardPreview === "function" ||
      typeof candidate.executeGraphQL === "function"
      ? candidate
      : new AuthoringGraphQLDataClient(
          { userSub: auth.userSub, accessToken: auth.accessToken }
        );
  };

  const AuthoringRevisionType = new GraphQLObjectType({
    name: "AuthoringRevision",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      revisionNumber: { type: new GraphQLNonNull(GraphQLInt) },
      parentRevisionId: { type: GraphQLID },
      source: { type: new GraphQLNonNull(GraphQLString) },
      summary: { type: new GraphQLNonNull(GraphQLString) },
      cardsMapJson: { type: new GraphQLNonNull(GraphQLString) },
      testsMapJson: { type: new GraphQLNonNull(GraphQLString) },
      encounterSpecJson: { type: GraphQLString },
      createdAt: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringThreadSummaryType = new GraphQLObjectType({
    name: "AuthoringThreadSummary",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      projectTitle: { type: GraphQLString },
      createdBySub: { type: new GraphQLNonNull(GraphQLID) },
      title: { type: new GraphQLNonNull(GraphQLString) },
      activeRevisionId: { type: GraphQLID },
      activeSessionId: { type: GraphQLID },
      badgesJson: { type: new GraphQLNonNull(GraphQLString) },
      isArchived: { type: new GraphQLNonNull(GraphQLBoolean) },
      createdAt: { type: new GraphQLNonNull(GraphQLString) },
      updatedAt: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringSnapshotSummaryType = new GraphQLObjectType({
    name: "AuthoringSnapshotSummary",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      pinnedRevisionId: { type: new GraphQLNonNull(GraphQLID) },
      label: { type: new GraphQLNonNull(GraphQLString) },
      snapshotJson: { type: new GraphQLNonNull(GraphQLString) },
      createdAt: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringProjectType = new GraphQLObjectType({
    name: "AuthoringProject",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      ownerSub: { type: new GraphQLNonNull(GraphQLID) },
      title: { type: new GraphQLNonNull(GraphQLString) },
      scope: { type: new GraphQLNonNull(GraphQLString) },
      isShared: { type: new GraphQLNonNull(GraphQLBoolean) },
      sharedCardKey: { type: GraphQLString },
      defaultStyleSheetArtHash: { type: GraphQLString },
      defaultPaletteHexes: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(GraphQLString))),
      },
      headRevisionId: { type: new GraphQLNonNull(GraphQLID) },
      headRevision: { type: AuthoringRevisionType },
      revisions: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringRevisionType))),
      },
      chatThread: { type: AuthoringThreadSummaryType },
      threads: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringThreadSummaryType))),
      },
      snapshots: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringSnapshotSummaryType))),
      },
      createdAt: { type: new GraphQLNonNull(GraphQLString) },
      updatedAt: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringArtReviewStateType = new GraphQLObjectType({
    name: "AuthoringArtReviewState",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: new GraphQLNonNull(GraphQLID) },
      revisionId: { type: new GraphQLNonNull(GraphQLID) },
      activeReviewJson: { type: GraphQLString },
      appliedProposalIds: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(GraphQLString))),
      },
    },
  });

  const AuthoringPendingChangeItemType = new GraphQLObjectType({
    name: "AuthoringPendingChangeItem",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      cardKey: { type: new GraphQLNonNull(GraphQLString) },
      title: { type: new GraphQLNonNull(GraphQLString) },
      category: { type: new GraphQLNonNull(GraphQLString) },
      summary: { type: new GraphQLNonNull(GraphQLString) },
      thumbnailUrl: { type: GraphQLString },
      cardDescJson: { type: GraphQLString },
      proposalSource: { type: GraphQLString },
      bespritedVersionId: { type: GraphQLString },
      effectHierarchyJson: { type: GraphQLString },
      messageId: { type: GraphQLID },
      toolCallId: { type: GraphQLString },
    },
  });

  const AuthoringPendingChangesStateType = new GraphQLObjectType({
    name: "AuthoringPendingChangesState",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: GraphQLID },
      revisionId: { type: GraphQLID },
      count: { type: new GraphQLNonNull(GraphQLInt) },
      items: {
        type: new GraphQLNonNull(
          new GraphQLList(new GraphQLNonNull(AuthoringPendingChangeItemType))
        ),
      },
    },
  });

  const AuthoringArtifactItemType = new GraphQLObjectType({
    name: "AuthoringArtifactItem",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      kind: { type: new GraphQLNonNull(GraphQLString) },
      title: { type: new GraphQLNonNull(GraphQLString) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: new GraphQLNonNull(GraphQLID) },
      messageId: { type: new GraphQLNonNull(GraphQLID) },
      toolCallId: { type: new GraphQLNonNull(GraphQLString) },
      thumbnail: { type: GraphQLString },
      cardKey: { type: GraphQLString },
      filePath: { type: GraphQLString },
    },
  });

  const AuthoringArtifactPageType = new GraphQLObjectType({
    name: "AuthoringArtifactPage",
    fields: {
      items: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringArtifactItemType))),
      },
      after: { type: GraphQLString },
    },
  });

  const AuthoringArtifactDetailType = new GraphQLObjectType({
    name: "AuthoringArtifactDetail",
    fields: {
      json: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringArtifactVersionType = new GraphQLObjectType({
    name: "AuthoringArtifactVersion",
    fields: {
      id: { type: new GraphQLNonNull(GraphQLID) },
      source: { type: new GraphQLNonNull(GraphQLString) },
      title: { type: new GraphQLNonNull(GraphQLString) },
      summary: { type: new GraphQLNonNull(GraphQLString) },
      createdAt: { type: new GraphQLNonNull(GraphQLString) },
      thumbnailUrl: { type: GraphQLString },
      revisionNumber: { type: GraphQLInt },
      isCurrent: { type: new GraphQLNonNull(GraphQLBoolean) },
    },
  });

  const WorkshopSearchPageType = new GraphQLObjectType({
    name: "WorkshopSearchPage",
    fields: {
      gzipBase64: { type: new GraphQLNonNull(GraphQLString) },
      after: { type: GraphQLString },
    },
  });

  const CommitAuthoringProjectPatchResultType = new GraphQLObjectType({
    name: "CommitAuthoringProjectPatchResult",
    fields: {
      ok: { type: new GraphQLNonNull(GraphQLBoolean) },
      revision: { type: AuthoringRevisionType },
      project: { type: AuthoringProjectType },
      conflictJson: { type: GraphQLString },
    },
  });

  const AuthoringSwitchThreadResultType = new GraphQLObjectType({
    name: "AuthoringSwitchThreadResult",
    fields: {
      thread: { type: new GraphQLNonNull(AuthoringThreadSummaryType) },
      messagesJson: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringArtReviewMutationResultType = new GraphQLObjectType({
    name: "AuthoringArtReviewMutationResult",
    fields: {
      state: { type: new GraphQLNonNull(AuthoringArtReviewStateType) },
      revision: { type: AuthoringRevisionType },
      project: { type: AuthoringProjectType },
    },
  });

  const PublishAuthoringPendingChangesResultType = new GraphQLObjectType({
    name: "PublishAuthoringPendingChangesResult",
    fields: {
      state: { type: new GraphQLNonNull(AuthoringPendingChangesStateType) },
      project: { type: AuthoringProjectType },
      revisionId: { type: GraphQLID },
      publishedCardKeys: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(GraphQLString))),
      },
      errorsJson: { type: GraphQLString },
    },
  });

  const RevertAuthoringArtifactVersionResultType = new GraphQLObjectType({
    name: "RevertAuthoringArtifactVersionResult",
    fields: {
      revertedSource: { type: new GraphQLNonNull(GraphQLString) },
      versionId: { type: GraphQLString },
      thumbnailUrl: { type: GraphQLString },
      revisionId: { type: GraphQLID },
      revisionNumber: { type: GraphQLInt },
      project: { type: AuthoringProjectType },
    },
  });

  const AuthoringUploadedArtType = new GraphQLObjectType({
    name: "AuthoringUploadedArt",
    fields: {
      sha256: { type: new GraphQLNonNull(GraphQLString) },
      artUrl: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const SaveAuthoringBespritedWidgetResultType = new GraphQLObjectType({
    name: "SaveAuthoringBespritedWidgetResult",
    fields: {
      resultJson: { type: new GraphQLNonNull(GraphQLString) },
      project: { type: AuthoringProjectType },
    },
  });

  const AuthoringBulkRecodeResultType = new GraphQLObjectType({
    name: "AuthoringBulkRecodeResult",
    fields: {
      resultJson: { type: new GraphQLNonNull(GraphQLString) },
      revision: { type: AuthoringRevisionType },
      project: { type: AuthoringProjectType },
    },
  });

  const AuthoringWorkspaceEventType = new GraphQLObjectType({
    name: "AuthoringWorkspaceEvent",
    fields: {
      type: { type: new GraphQLNonNull(GraphQLString) },
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: GraphQLID },
      revisionId: { type: GraphQLID },
      actorSub: { type: GraphQLID },
      timestamp: { type: new GraphQLNonNull(GraphQLString) },
      project: { type: AuthoringProjectType },
      artReview: { type: AuthoringArtReviewStateType },
      pendingChanges: { type: AuthoringPendingChangesStateType },
    },
  });

  const AuthoringConversationsEventType = new GraphQLObjectType({
    name: "AuthoringConversationsEvent",
    fields: {
      type: { type: new GraphQLNonNull(GraphQLString) },
      thread: { type: AuthoringThreadSummaryType },
      removedThreadId: { type: GraphQLID },
      timestamp: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const CommitAuthoringProjectPatchInput = new GraphQLInputObjectType({
    name: "CommitAuthoringProjectPatchInput",
    fields: {
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      expectedBaseRevisionId: { type: new GraphQLNonNull(GraphQLID) },
      restoreRevisionId: { type: GraphQLID },
      patchesJson: { type: GraphQLString },
      proposedCardsMapJson: { type: GraphQLString },
      encounterSpecJson: { type: GraphQLString },
      testsMapJson: { type: GraphQLString },
      artAssignmentsJson: { type: GraphQLString },
      summary: { type: GraphQLString },
    },
  });

  const AuthoringArtReviewArtifactRefInput = new GraphQLInputObjectType({
    name: "AuthoringArtReviewArtifactRefInput",
    fields: {
      messageId: { type: new GraphQLNonNull(GraphQLID) },
      toolCallId: { type: new GraphQLNonNull(GraphQLString) },
      artifactId: { type: new GraphQLNonNull(GraphQLString) },
    },
  });

  const AuthoringArtReviewInput = new GraphQLInputObjectType({
    name: "AuthoringArtReviewInput",
    fields: {
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: new GraphQLNonNull(GraphQLID) },
      revision: { type: new GraphQLNonNull(GraphQLID) },
      action: { type: new GraphQLNonNull(GraphQLString) },
      id: { type: GraphQLID },
      proposal: { type: GraphQLString },
      cardKey: { type: GraphQLString },
      artifact: { type: AuthoringArtReviewArtifactRefInput },
    },
  });

  const PublishAuthoringPendingChangesInput = new GraphQLInputObjectType({
    name: "PublishAuthoringPendingChangesInput",
    fields: {
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      threadId: { type: GraphQLID },
      action: { type: new GraphQLNonNull(GraphQLString) },
      itemId: { type: GraphQLString },
    },
  });

  const RevertAuthoringArtifactVersionInput = new GraphQLInputObjectType({
    name: "RevertAuthoringArtifactVersionInput",
    fields: {
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      versionId: { type: new GraphQLNonNull(GraphQLString) },
      kind: { type: GraphQLString },
      cardKey: { type: GraphQLString },
      filePath: { type: GraphQLString },
    },
  });

  const AuthoringBulkRecodeInput = new GraphQLInputObjectType({
    name: "AuthoringBulkRecodeInput",
    fields: {
      projectId: { type: new GraphQLNonNull(GraphQLID) },
      action: { type: GraphQLString },
      baseRevisionId: { type: GraphQLID },
      batchId: { type: GraphQLID },
      rowsJson: { type: GraphQLString },
      approvedCardKeys: { type: new GraphQLList(new GraphQLNonNull(GraphQLString)) },
      batchCardKeys: { type: new GraphQLList(new GraphQLNonNull(GraphQLString)) },
      modelId: { type: GraphQLString },
    },
  });

  const ReportAuthoringClientErrorInput = new GraphQLInputObjectType({
    name: "ReportAuthoringClientErrorInput",
    fields: {
      source: { type: new GraphQLNonNull(GraphQLString) },
      name: { type: new GraphQLNonNull(GraphQLString) },
      message: { type: new GraphQLNonNull(GraphQLString) },
      stack: { type: GraphQLString },
      buildId: { type: GraphQLString },
      action: { type: GraphQLString },
      width: { type: GraphQLInt },
      height: { type: GraphQLInt },
      dpr: { type: GraphQLFloat },
      heapBytes: { type: GraphQLInt },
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
        args: {
          threadId: { type: new GraphQLNonNull(GraphQLID) },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const access = await resolveThreadAccess(auth, args.threadId);
          if (!access.canView) {
            throw new Error("NOT_FOUND: Thread not found.");
          }
          const client = createDataClient(auth);
          const rows = await client.getThreadMessages(args.threadId);
          const conv = await loadConv(
            client as unknown as AuthoringGraphQLDataClient,
            args.threadId,
            rows
          );
          const participants = await sharing.getThreadParticipants(args.threadId, auth);
          return {
            threadId: args.threadId,
            activeMessageId: conv.active?.messageId ?? null,
            messagesJson: JSON.stringify(conv.messages),
            accessRole: access.role,
            canEdit: access.canEdit,
            canManageSharing: access.canManageSharing,
            participants,
          };
        },
      },
      authoringThreadSharing: {
        type: new GraphQLNonNull(AuthoringShareSummaryType),
        args: { threadId: { type: new GraphQLNonNull(GraphQLID) } },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const access = await resolveThreadAccess(auth, args.threadId);
          if (!access.canView) {
            throw new Error("NOT_FOUND: Thread not found.");
          }
          return sharing.getThreadShareSummary(auth.userSub, args.threadId, auth);
        },
      },
      authoringAllShares: {
        type: new GraphQLNonNull(AuthoringManagedSharesType),
        resolve: async (_root, _args, ctx) => {
          const auth = requireAuth(ctx);
          return sharing.listAllManagedShares(auth.userSub, auth);
        },
      },
      resolveAuthoringShareLink: {
        type: AuthoringShareLinkType,
        args: { inviteId: { type: new GraphQLNonNull(GraphQLID) } },
        resolve: async (_root, args, ctx) =>
          sharing.resolveShareLinkAsync(String(args.inviteId), ctx.auth),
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
      authoringProjects: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringProjectType))),
        resolve: async (_root, _args, ctx) => {
          const auth = requireAuth(ctx);
          return queryAuthoringProjects({ auth, gqlClient: asFullDataClient(auth) });
        },
      },
      authoringProject: {
        type: AuthoringProjectType,
        args: { projectId: { type: new GraphQLNonNull(GraphQLID) } },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return queryAuthoringProject({
            auth,
            projectId: String(args.projectId),
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      authoringConversations: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringThreadSummaryType))),
        resolve: async (_root, _args, ctx) => {
          const auth = requireAuth(ctx);
          return queryAuthoringConversations({ auth, gqlClient: asFullDataClient(auth) });
        },
      },
      authoringArtReview: {
        type: new GraphQLNonNull(AuthoringArtReviewStateType),
        args: {
          projectId: { type: new GraphQLNonNull(GraphQLID) },
          threadId: { type: new GraphQLNonNull(GraphQLID) },
          revisionId: { type: GraphQLID },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const gqlClient = asFullDataClient(auth);
          const rev =
            args.revisionId != null && String(args.revisionId).trim()
              ? String(args.revisionId)
              : (await gqlClient.getProject(String(args.projectId)))?.headRevisionId ?? "";
          if (!rev) {
            return {
              id: `${args.projectId}:${args.threadId}`,
              projectId: String(args.projectId),
              threadId: String(args.threadId),
              revisionId: "",
              activeReviewJson: null,
              appliedProposalIds: [],
            };
          }
          const res = await executeAuthoringArtReview({
            auth,
            input: {
              projectId: String(args.projectId),
              threadId: String(args.threadId),
              revision: rev,
              action: "read",
            },
            gqlClient,
          });
          return res.state;
        },
      },
      authoringPendingChanges: {
        type: new GraphQLNonNull(AuthoringPendingChangesStateType),
        args: {
          projectId: { type: new GraphQLNonNull(GraphQLID) },
          threadId: { type: GraphQLID },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return getAuthoringPendingChangesState({
            auth,
            projectId: String(args.projectId),
            threadId: args.threadId ? String(args.threadId) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      authoringArtifacts: {
        type: new GraphQLNonNull(AuthoringArtifactPageType),
        args: {
          tab: { type: GraphQLString },
          kinds: { type: new GraphQLList(new GraphQLNonNull(GraphQLString)) },
          after: { type: GraphQLString },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return queryAuthoringArtifacts({
            auth,
            tab: args.tab ? String(args.tab) : undefined,
            kinds: Array.isArray(args.kinds) ? args.kinds.map(String) : undefined,
            after: args.after ? String(args.after) : undefined,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      authoringArtifactPreview: {
        type: AuthoringArtifactDetailType,
        args: {
          projectId: { type: GraphQLID },
          messageId: { type: new GraphQLNonNull(GraphQLID) },
          toolCallId: { type: new GraphQLNonNull(GraphQLString) },
          artifactId: { type: new GraphQLNonNull(GraphQLString) },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const detail = await queryAuthoringArtifactPreview({
            auth,
            projectId: args.projectId ? String(args.projectId) : null,
            messageId: String(args.messageId),
            toolCallId: String(args.toolCallId),
            artifactId: String(args.artifactId),
            gqlClient: asFullDataClient(auth),
          });
          return detail ? { json: JSON.stringify(detail) } : null;
        },
      },
      authoringArtifactHistory: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(AuthoringArtifactVersionType))),
        args: {
          projectId: { type: new GraphQLNonNull(GraphQLID) },
          cardKey: { type: GraphQLString },
          filePath: { type: GraphQLString },
          kind: { type: GraphQLString },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return queryAuthoringArtifactHistory({
            auth,
            projectId: String(args.projectId),
            cardKey: args.cardKey ? String(args.cardKey) : null,
            filePath: args.filePath ? String(args.filePath) : null,
            kind: args.kind ? String(args.kind) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      workshopSearch: {
        type: new GraphQLNonNull(WorkshopSearchPageType),
        args: { after: { type: GraphQLString } },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return queryWorkshopSearchPage({
            auth,
            after: args.after ? String(args.after) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      authoringSharedCardPreview: {
        type: GraphQLString,
        args: {
          projectId: { type: new GraphQLNonNull(GraphQLID) },
          cardKey: { type: GraphQLString },
        },
        resolve: async (_root, args, ctx) =>
          queryAuthoringSharedCardPreview({
            auth: ctx.auth,
            projectId: String(args.projectId),
            cardKey: args.cardKey ? String(args.cardKey) : null,
          }),
      },
      authoringRogueRun: {
        type: new GraphQLNonNull(GraphQLString),
        resolve: async (_root, _args, ctx) => {
          const auth = requireAuth(ctx);
          return queryAuthoringRogueRun({ auth, gqlClient: asFullDataClient(auth) });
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
          if (auth.isGuest) {
            throw new Error("FORBIDDEN: Guest viewers cannot send messages.");
          }
          if (input.threadId) {
            const access = await resolveThreadAccess(auth, String(input.threadId));
            if (!access.canEdit) {
              throw new Error(
                access.canView
                  ? "FORBIDDEN: View-only conversants cannot send messages."
                  : "NOT_FOUND: Thread not found."
              );
            }
          }
          let messages: unknown;
          try {
            messages = JSON.parse(String(input.messagesJson ?? "[]"));
          } catch {
            throw new Error("BAD_REQUEST: messagesJson must be valid JSON.");
          }
          if (!Array.isArray(messages) || messages.length === 0) {
            throw new Error("BAD_REQUEST: messagesJson must be a non-empty array.");
          }
          const marker = messages.at(-1)?.metadata?.retryOf;
          const retryOf = typeof marker === "string" && marker ? marker : undefined;
          const profile = sharing.getProfile(auth.userSub, "EDITOR");
          if (input.threadId) {
            const tid = String(input.threadId);
            const active = await getActiveId(tid);
            if (active) {
              // An automatic retry must never steer a newer conversation.
              if (retryOf) return {threadId:tid, messageId:active};
              const last = messages[messages.length - 1] as {
                parts?: Array<{ type?: string; text?: string }>;
                content?: string;
              };
              const text =
                last?.parts
                  ?.filter((p) => p?.type === "text" && typeof p.text === "string")
                  .map((p) => p.text)
                  .join("\n")
                  .trim() ||
                (typeof last?.content === "string" ? last.content.trim() : "");
              if (text) {
                const queue = createQueue(tid, auth.userSub);
                await queue.add("", {
                  id: `steer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                  mode: "steer",
                  text,
                  authorSub: auth.userSub,
                  authorDisplayName: profile.displayName,
                });
                sharing.publishThreadEvent({
                  type: "QUEUE_UPDATED",
                  threadId: tid,
                  actorSub: auth.userSub,
                  actorDisplayName: profile.displayName,
                  messageId: active,
                  timestamp: new Date().toISOString(),
                });
              }
              return { threadId: tid, messageId: active };
            }
          }
          const launched = await launchChatTurn({
            auth,
            projectId: String(input.projectId ?? ""),
            threadId: input.threadId ? String(input.threadId) : undefined,
            dimetricView: input.dimetricView === true,
            ...(retryOf && {retryOf}),
            messages,
          });
          sharing.setActiveRunOwner(launched.threadId, auth.userSub);
          sharing.publishThreadEvent({
            type: "RUN_STARTED",
            threadId: launched.threadId,
            actorSub: auth.userSub,
            actorDisplayName: profile.displayName,
            messageId: launched.messageId,
            timestamp: new Date().toISOString(),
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
          if (auth.isGuest) {
            throw new Error("FORBIDDEN: Guest viewers cannot steer or queue messages.");
          }
          const access = await resolveThreadAccess(auth, String(input.threadId));
          if (!access.canEdit) {
            throw new Error(
              access.canView
                ? "FORBIDDEN: View-only conversants cannot steer or queue messages."
                : "NOT_FOUND: Thread not found."
            );
          }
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
            if (!row || row.role !== "assistant" || (!access.canEdit && row.authorSub !== auth.userSub)) {
              throw new Error("FORBIDDEN: You do not have permission to steer this response.");
            }
          } else {
            if (!access.canEdit && !(await client.canReadThread(input.threadId))) {
              throw new Error("NOT_FOUND: Thread not found.");
            }
            const currentActiveId = await getActiveId(input.threadId);
            if (currentActiveId) {
              const row = (await client.getThreadMessages(input.threadId)).find(
                (r) => r.id === currentActiveId
              );
              if (row && row.role === "assistant") {
                targetMessageId = currentActiveId;
              }
            }
          }

          const profile = sharing.getProfile(auth.userSub, access.role === "OWNER" ? "OWNER" : "EDITOR");
          await queue.add(targetMessageId, {
            id: String(input.id),
            mode,
            text,
            authorSub: auth.userSub,
            authorDisplayName: profile.displayName,
          });
          sharing.publishThreadEvent({
            type: "QUEUE_UPDATED",
            threadId: String(input.threadId),
            actorSub: auth.userSub,
            actorDisplayName: profile.displayName,
            messageId: targetMessageId || null,
            timestamp: new Date().toISOString(),
          });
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
          if (auth.isGuest) {
            throw new Error("FORBIDDEN: Guest viewers cannot modify queued follow-ups.");
          }
          const access = await resolveThreadAccess(auth, String(args.threadId));
          if (!access.canEdit) {
            throw new Error(
              access.canView
                ? "FORBIDDEN: View-only conversants cannot modify queued follow-ups."
                : "NOT_FOUND: Thread not found."
            );
          }
          const queue = createQueue(args.threadId, auth.userSub);
          await queue.remove(args.id, {
            actorSub: auth.userSub,
            canModerateAll: access.canManageSharing,
          });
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
          if (auth.isGuest) {
            throw new Error("FORBIDDEN: Guest viewers cannot stop runs.");
          }
          const access = await resolveThreadAccess(auth, args.threadId);
          if (!access.canEdit) {
            throw new Error(
              access.canView
                ? "FORBIDDEN: View-only conversants cannot stop runs."
                : "NOT_FOUND: Thread not found."
            );
          }
          const activeOwner = await sharing.getActiveRunOwnerAsync(args.threadId);
          if (activeOwner && activeOwner !== auth.userSub && !access.canManageSharing) {
            throw new Error("FORBIDDEN: Only the conversation owner or the user who started this run can stop it.");
          }
          const client = createDataClient(auth);
          const stopped = await stopRun(args.threadId, async (active) => {
            if (access.canManageSharing) return true;
            if (activeOwner) return activeOwner === auth.userSub;
            const row = (await client.getThreadMessages(args.threadId)).find(
              (m) => m.id === active
            );
            return row?.authorSub === auth.userSub;
          });
          if (stopped) {
            sharing.setActiveRunOwner(args.threadId, null);
            sharing.publishThreadEvent({
              type: "RUN_STOPPED",
              threadId: args.threadId,
              actorSub: auth.userSub,
              timestamp: new Date().toISOString(),
            });
          }
          return stopped;
        },
      },
      inviteAuthoringCollaborator: {
        type: new GraphQLNonNull(AuthoringShareSummaryType),
        args: { input: { type: new GraphQLNonNull(InviteAuthoringCollaboratorInput) } },
        resolve: async (_root, { input }, ctx) => {
          const auth = requireAuth(ctx);
          const projectId = String(input.projectId);
          const threadId = String(input.threadId);
          await resolveThreadAccess(auth, threadId, projectId);
          const role = input.role === "EDITOR" ? "EDITOR" : "VIEWER";
          return sharing.inviteCollaborator({
            actorSub: auth.userSub,
            projectId,
            threadId,
            targetUserSub: String(input.targetUserSub),
            targetUsername: input.targetUsername ? String(input.targetUsername) : undefined,
            targetDisplayName: input.targetDisplayName ? String(input.targetDisplayName) : undefined,
            role,
            auth,
          });
        },
      },
      removeAuthoringCollaborator: {
        type: new GraphQLNonNull(AuthoringShareSummaryType),
        args: {
          threadId: { type: new GraphQLNonNull(GraphQLID) },
          userSub: { type: new GraphQLNonNull(GraphQLID) },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const threadId = String(args.threadId);
          await resolveThreadAccess(auth, threadId);
          return sharing.removeCollaborator({
            actorSub: auth.userSub,
            threadId,
            targetUserSub: String(args.userSub),
            auth,
          });
        },
      },
      upsertAuthoringShareLink: {
        type: new GraphQLNonNull(AuthoringShareLinkType),
        args: { input: { type: new GraphQLNonNull(UpsertAuthoringShareLinkInput) } },
        resolve: async (_root, { input }, ctx) => {
          const auth = requireAuth(ctx);
          const scope: ShareScope =
            input.scope === "ARTIFACT" ? "ARTIFACT" : input.scope === "PROJECT" ? "PROJECT" : "THREAD";
          const role: ShareLinkRole = input.role === "EDITOR" ? "EDITOR" : "VIEWER";
          const artifactKind = input.artifactKind ? (String(input.artifactKind) as ArtifactKind) : null;
          const projectId = String(input.projectId);
          const threadId = input.threadId ? String(input.threadId) : null;
          if (threadId) {
            await resolveThreadAccess(auth, threadId, projectId);
          }
          return sharing.createOrUpdateShareLink({
            actorSub: auth.userSub,
            scope,
            projectId,
            threadId,
            artifactKey: input.artifactKey ? String(input.artifactKey) : null,
            artifactKind,
            title: input.title ? String(input.title) : undefined,
            role,
            requiresAuth: typeof input.requiresAuth === "boolean" ? input.requiresAuth : undefined,
            rotate: input.rotate === true,
            auth,
          });
        },
      },
      revokeAuthoringShareLink: {
        type: new GraphQLNonNull(GraphQLBoolean),
        args: { linkId: { type: new GraphQLNonNull(GraphQLID) } },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return sharing.revokeShareLink(auth.userSub, String(args.linkId), auth);
        },
      },
      acceptAuthoringShareLink: {
        type: new GraphQLNonNull(AuthoringShareLinkType),
        args: { inviteId: { type: new GraphQLNonNull(GraphQLID) } },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const accepted = await sharing.acceptShareLink({
            userSub: auth.userSub,
            username: auth.username,
            isGuest: auth.isGuest,
            inviteId: String(args.inviteId),
            auth,
          });
          if (accepted.link.threadId && !auth.isGuest) {
            const gqlClient = asFullDataClient(auth);
            const sharedThread = await gqlClient
              .getChatThread(accepted.link.threadId)
              .catch(() => null);
            if (sharedThread) {
              void broadcastConversationChange({
                actorSub: auth.userSub,
                type: "UPSERTED",
                thread: normalizeThreadSummary(sharedThread, accepted.link.title),
              }).catch(() => undefined);
            }
          }
          return accepted.link;
        },
      },
      deleteAuthoringMessage: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(GraphQLID))),
        args: {
          threadId: { type: new GraphQLNonNull(GraphQLID) },
          messageId: { type: new GraphQLNonNull(GraphQLID) },
        },
        resolve: (_root, args, ctx) => handleDeleteOrRewind(args.threadId, args.messageId, false, ctx),
      },
      rewindAuthoringThread: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(GraphQLID))),
        args: {
          threadId: { type: new GraphQLNonNull(GraphQLID) },
          messageId: { type: new GraphQLNonNull(GraphQLID) },
        },
        resolve: (_root, args, ctx) => handleDeleteOrRewind(args.threadId, args.messageId, true, ctx),
      },
      createAuthoringProject: {
        type: new GraphQLNonNull(AuthoringProjectType),
        args: {
          title: { type: new GraphQLNonNull(GraphQLString) },
          scope: { type: GraphQLString },
          initialCardsMapJson: { type: GraphQLString },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return executeCreateAuthoringProject({
            auth,
            title: String(args.title),
            scope: args.scope ? String(args.scope) : null,
            initialCardsMapJson: args.initialCardsMapJson ? String(args.initialCardsMapJson) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      commitAuthoringProjectPatch: {
        type: new GraphQLNonNull(CommitAuthoringProjectPatchResultType),
        args: {
          input: { type: new GraphQLNonNull(CommitAuthoringProjectPatchInput) },
        },
        resolve: async (_root, { input }, ctx) => {
          const auth = requireAuth(ctx);
          return executeCommitAuthoringProjectPatch({
            auth,
            projectId: String(input.projectId),
            expectedBaseRevisionId: String(input.expectedBaseRevisionId),
            restoreRevisionId: input.restoreRevisionId ? String(input.restoreRevisionId) : null,
            patchesJson: input.patchesJson ? String(input.patchesJson) : null,
            proposedCardsMapJson: input.proposedCardsMapJson
              ? String(input.proposedCardsMapJson)
              : null,
            encounterSpecJson: input.encounterSpecJson ? String(input.encounterSpecJson) : null,
            testsMapJson: input.testsMapJson ? String(input.testsMapJson) : null,
            artAssignmentsJson: input.artAssignmentsJson ? String(input.artAssignmentsJson) : null,
            summary: input.summary ? String(input.summary) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      createAuthoringThread: {
        type: new GraphQLNonNull(AuthoringThreadSummaryType),
        args: {
          projectId: { type: new GraphQLNonNull(GraphQLID) },
          title: { type: GraphQLString },
          activeRevisionId: { type: GraphQLID },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return executeCreateAuthoringThread({
            auth,
            projectId: String(args.projectId),
            title: args.title ? String(args.title) : null,
            activeRevisionId: args.activeRevisionId ? String(args.activeRevisionId) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      renameAuthoringThread: {
        type: new GraphQLNonNull(AuthoringThreadSummaryType),
        args: {
          threadId: { type: new GraphQLNonNull(GraphQLID) },
          title: { type: new GraphQLNonNull(GraphQLString) },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return executeRenameAuthoringThread({
            auth,
            threadId: String(args.threadId),
            title: String(args.title),
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      switchAuthoringThread: {
        type: new GraphQLNonNull(AuthoringSwitchThreadResultType),
        args: {
          threadId: { type: new GraphQLNonNull(GraphQLID) },
          activeRevisionId: { type: GraphQLID },
          activeSessionId: { type: GraphQLID },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return executeSwitchAuthoringThread({
            auth,
            threadId: String(args.threadId),
            activeRevisionId:
              args.activeRevisionId !== undefined
                ? args.activeRevisionId
                  ? String(args.activeRevisionId)
                  : null
                : undefined,
            activeSessionId:
              args.activeSessionId !== undefined
                ? args.activeSessionId
                  ? String(args.activeSessionId)
                  : null
                : undefined,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      archiveAuthoringThread: {
        type: new GraphQLNonNull(AuthoringThreadSummaryType),
        args: {
          threadId: { type: new GraphQLNonNull(GraphQLID) },
          projectId: { type: GraphQLID },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return executeArchiveAuthoringThread({
            auth,
            threadId: String(args.threadId),
            projectId: args.projectId ? String(args.projectId) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      mutateAuthoringArtReview: {
        type: new GraphQLNonNull(AuthoringArtReviewMutationResultType),
        args: {
          input: { type: new GraphQLNonNull(AuthoringArtReviewInput) },
        },
        resolve: async (_root, { input }, ctx) => {
          const auth = requireAuth(ctx);
          const out = await executeAuthoringArtReview({
            auth,
            input: {
              projectId: String(input.projectId),
              threadId: String(input.threadId),
              revision: String(input.revision),
              action: String(input.action) as "read" | "stage" | "discard" | "finalize" | "apply",
              ...(input.id ? { id: String(input.id) } : {}),
              ...(input.proposal ? { proposal: String(input.proposal) } : {}),
              ...(input.cardKey ? { cardKey: String(input.cardKey) } : {}),
              ...(input.artifact
                ? {
                    artifact: {
                      messageId: String(input.artifact.messageId),
                      toolCallId: String(input.artifact.toolCallId),
                      artifactId: String(input.artifact.artifactId),
                    },
                  }
                : {}),
            },
            gqlClient: asFullDataClient(auth),
          });
          return {
            state: out.state,
            revision: out.revision,
            project: out.project,
          };
        },
      },
      publishAuthoringPendingChanges: {
        type: new GraphQLNonNull(PublishAuthoringPendingChangesResultType),
        args: {
          input: { type: new GraphQLNonNull(PublishAuthoringPendingChangesInput) },
        },
        resolve: async (_root, { input }, ctx) => {
          const auth = requireAuth(ctx);
          const action = input.action === "publish_one" ? "publish_one" : "publish_all";
          return executePublishAuthoringPendingChanges({
            auth,
            projectId: String(input.projectId),
            threadId: input.threadId ? String(input.threadId) : null,
            action,
            itemId: input.itemId ? String(input.itemId) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      revertAuthoringArtifactVersion: {
        type: new GraphQLNonNull(RevertAuthoringArtifactVersionResultType),
        args: {
          input: { type: new GraphQLNonNull(RevertAuthoringArtifactVersionInput) },
        },
        resolve: async (_root, { input }, ctx) => {
          const auth = requireAuth(ctx);
          return executeRevertAuthoringArtifactVersion({
            auth,
            projectId: String(input.projectId),
            versionId: String(input.versionId),
            kind: input.kind ? String(input.kind) : null,
            cardKey: input.cardKey ? String(input.cardKey) : null,
            filePath: input.filePath ? String(input.filePath) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      uploadAuthoringArt: {
        type: new GraphQLNonNull(AuthoringUploadedArtType),
        args: {
          projectId: { type: new GraphQLNonNull(GraphQLID) },
          cardKey: { type: GraphQLString },
          pngBase64: { type: new GraphQLNonNull(GraphQLString) },
          prompt: { type: GraphQLString },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return executeUploadAuthoringArt({
            auth,
            projectId: String(args.projectId),
            cardKey: args.cardKey ? String(args.cardKey) : null,
            pngBase64: String(args.pngBase64),
            prompt: args.prompt ? String(args.prompt) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      saveAuthoringBespritedWidget: {
        type: new GraphQLNonNull(SaveAuthoringBespritedWidgetResultType),
        args: {
          session: { type: new GraphQLNonNull(GraphQLString) },
          action: { type: GraphQLString },
          cardKey: { type: GraphQLString },
          revision: { type: GraphQLInt },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return executeSaveAuthoringBespritedWidget({
            auth,
            session: String(args.session),
            action: args.action ? String(args.action) : null,
            cardKey: args.cardKey ? String(args.cardKey) : null,
            revision: typeof args.revision === "number" ? args.revision : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      runAuthoringSandboxTests: {
        type: new GraphQLNonNull(GraphQLString),
        args: {
          projectId: { type: new GraphQLNonNull(GraphQLID) },
          cardsMapJson: { type: GraphQLString },
          testsMapJson: { type: GraphQLString },
          fuzzGames: { type: GraphQLInt },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return executeRunAuthoringSandboxTests({
            auth,
            projectId: String(args.projectId),
            cardsMapJson: args.cardsMapJson ? String(args.cardsMapJson) : null,
            testsMapJson: args.testsMapJson ? String(args.testsMapJson) : null,
            fuzzGames: typeof args.fuzzGames === "number" ? args.fuzzGames : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      mutateAuthoringBulkRecode: {
        type: new GraphQLNonNull(AuthoringBulkRecodeResultType),
        args: {
          input: { type: new GraphQLNonNull(AuthoringBulkRecodeInput) },
        },
        resolve: async (_root, { input }, ctx) => {
          const auth = requireAuth(ctx);
          return executeMutateAuthoringBulkRecode({
            auth,
            projectId: String(input.projectId),
            action: input.action ? String(input.action) : null,
            baseRevisionId: input.baseRevisionId ? String(input.baseRevisionId) : null,
            batchId: input.batchId ? String(input.batchId) : null,
            rowsJson: input.rowsJson ? String(input.rowsJson) : null,
            approvedCardKeys: Array.isArray(input.approvedCardKeys)
              ? input.approvedCardKeys.map(String)
              : null,
            batchCardKeys: Array.isArray(input.batchCardKeys)
              ? input.batchCardKeys.map(String)
              : null,
            modelId: input.modelId ? String(input.modelId) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      mutateAuthoringProjectAction: {
        type: new GraphQLNonNull(GraphQLString),
        args: {
          operation: { type: new GraphQLNonNull(GraphQLString) },
          payloadJson: { type: new GraphQLNonNull(GraphQLString) },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          const result = await executeAuthoringProjectAction({
            auth,
            operation: String(args.operation),
            payloadJson: String(args.payloadJson),
            gqlClient: asFullDataClient(auth),
          });
          return JSON.stringify(result);
        },
      },
      mutateAuthoringSharePlay: {
        type: new GraphQLNonNull(GraphQLString),
        args: {
          operation: { type: new GraphQLNonNull(GraphQLString) },
          payloadJson: { type: new GraphQLNonNull(GraphQLString) },
        },
        resolve: async (_root, args, ctx) => {
          const result = await executeMutateAuthoringSharePlay({
            auth: ctx.auth,
            operation: String(args.operation),
            payloadJson: String(args.payloadJson),
            gqlClient: ctx.auth ? asFullDataClient(ctx.auth) : undefined,
          });
          return JSON.stringify(result);
        },
      },
      mutateAuthoringRogueRun: {
        type: new GraphQLNonNull(GraphQLString),
        args: {
          action: { type: new GraphQLNonNull(GraphQLString) },
          payloadJson: { type: GraphQLString },
        },
        resolve: async (_root, args, ctx) => {
          const auth = requireAuth(ctx);
          return executeMutateAuthoringRogueRun({
            auth,
            action: String(args.action),
            payloadJson: args.payloadJson ? String(args.payloadJson) : null,
            gqlClient: asFullDataClient(auth),
          });
        },
      },
      reportAuthoringClientError: {
        type: new GraphQLNonNull(GraphQLBoolean),
        args: {
          input: { type: new GraphQLNonNull(ReportAuthoringClientErrorInput) },
        },
        resolve: (_root, { input }) => executeReportAuthoringClientError(input),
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
      authoringThreadEvents: {
        type: new GraphQLNonNull(AuthoringThreadEventType),
        args: {
          threadId: { type: new GraphQLNonNull(GraphQLID) },
        },
        subscribe: async function* (_root, args, ctx) {
          const auth = requireAuth(ctx);
          const access = await resolveThreadAccess(auth, args.threadId);
          if (!access.canView) {
            throw new Error("FORBIDDEN: Access denied to thread events.");
          }
          const abort = new AbortController();
          try {
            for await (const evt of sharing.subscribeThreadEvents(args.threadId, abort.signal)) {
              yield {
                authoringThreadEvents: {
                  ...evt,
                  removedMessageIds: evt.removedMessageIds ?? [],
                },
              };
            }
          } finally {
            abort.abort();
          }
        },
      },
      authoringWorkspaceUpdated: {
        type: new GraphQLNonNull(AuthoringWorkspaceEventType),
        args: {
          projectId: { type: new GraphQLNonNull(GraphQLID) },
        },
        subscribe: async function* (_root, args, ctx) {
          const auth = requireAuth(ctx);
          const projectId = String(args.projectId);
          const gqlClient = asFullDataClient(auth);
          const project = await gqlClient.getProject(projectId).catch(() => null);
          if (!project) {
            const preview = await gqlClient
              .getSharedCardPreview({ projectId })
              .catch(() => null);
            if (!preview) {
              throw new Error("FORBIDDEN: Access denied to project workspace events.");
            }
          }
          const abort = new AbortController();
          try {
            for await (const evt of getAuthoringRealtimeEventBus().subscribeWorkspace(
              projectId,
              abort.signal
            )) {
              yield { authoringWorkspaceUpdated: evt };
            }
          } finally {
            abort.abort();
          }
        },
      },
      authoringConversationsUpdated: {
        type: new GraphQLNonNull(AuthoringConversationsEventType),
        subscribe: async function* (_root, _args, ctx) {
          const auth = requireAuth(ctx);
          const abort = new AbortController();
          try {
            for await (const evt of getAuthoringRealtimeEventBus().subscribeConversations(
              auth.userSub,
              abort.signal
            )) {
              yield { authoringConversationsUpdated: evt };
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

    const extractedCtx = otelPropagation.extract(otelContext.active(), req.headers);
    const opName = typeof body.operationName === "string" && body.operationName.trim()
      ? body.operationName.trim()
      : "anonymous";
    const tracer = otelTrace.getTracer("spellsource.authoring.graphql");

    await otelContext.with(extractedCtx, async () => {
      await tracer.startActiveSpan(
        `graphql.authoring.${opName}`,
        {
          kind: SpanKind.SERVER,
          attributes: {
            "graphql.operation.name": opName,
          },
        },
        async (span) => {
          try {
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

            if (result.errors && result.errors.length > 0) {
              const first = result.errors[0];
              span.setAttribute("graphql.errors.count", result.errors.length);
              span.setAttribute("graphql.error.message", first.message);
              for (const gqlErr of result.errors) {
                span.recordException(gqlErr.originalError ?? gqlErr);
              }
              span.setStatus({
                code: SpanStatusCode.ERROR,
                message: first.message,
              });
            } else {
              span.setStatus({ code: SpanStatusCode.OK });
            }

            res.writeHead(200, {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "private, no-store",
            });
            res.end(JSON.stringify(result));
          } catch (err) {
            span.recordException(err as Error);
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: err instanceof Error ? err.message : String(err),
            });
            throw err;
          } finally {
            span.end();
          }
        }
      );
    });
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
