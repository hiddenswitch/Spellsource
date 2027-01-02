import { sanitizeWorkshopErrorText } from "../../lib/authoring-error-display";
import type {
  CardsMap,
  LiveSessionMode,
  ProjectScope,
  Rfc6902PatchOp,
  RogueEncounterSpec,
  SnapshotCompatibilityMode,
  TestsMap,
} from "../../lib/authoring-types";
import { recordFailure, runWithChildSpan } from "../telemetry/tracing";
import { prepareAssignedArt } from "./art-proposals";
import { matchStart } from "./core/match-setup";
import { AuthoringGraphQLDataClient } from "./graphql-data-client";
import {
  awaitMatchSetup,
  matchCredentials,
  MatchOriginError,
  readMatchReceipt,
  recordMatchOrigin,
  resolveResumedMatchSeat,
  retirePreviousMatch,
} from "./match-receipt";
import { preparedSession, publishedSeat, selectedDeck } from "./opponent-decks";
import { resolveProjectArt } from "./project-art";
import type { ResolvedAuthoringAuth } from "./request-auth";
import { getAuthoringSharingService } from "./sharing-service";
import {
  validateStatusVisualJson,
  validateVfxJson,
  VfxValidationError,
} from "./vfx-save";
import { recordWorkshopMatchSpan } from "./workshop-match-trace";
import {
  broadcastConversationChange,
  broadcastProjectRefresh,
  normalizeProject,
  normalizeRevision,
  normalizeThreadSummary,
  type NormalizedAuthoringProject,
  type NormalizedAuthoringRevision,
  type NormalizedAuthoringThreadSummary,
} from "./workspace-events";

const GUEST_BLOCKED_PROJECT_OPS = new Set([
  "preview_board",
  "create_project",
  "commit_patch",
  "submit_treasure",
  "set_sharing",
  "set_style_config",
  "fork_shared_project",
  "save_snapshot",
  "set_snapshot_play_link",
  "create_thread",
  "rename_thread",
  "archive_thread",
  "steer_match",
  "validate_vfx",
  "start_constructed_bot_match",
]);

function requireFullAccount(auth: ResolvedAuthoringAuth, actionLabel = "edit or save changes"): void {
  if (auth.isGuest) {
    throw new Error(`FORBIDDEN: Sign in with a full Spellsource account to ${actionLabel}.`);
  }
}

export async function queryAuthoringProjects(params: {
  auth: ResolvedAuthoringAuth;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<NormalizedAuthoringProject[]> {
  return runWithChildSpan("authoring.workspace.list_projects", {}, async () => {
    const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
    const list = await client.listProjects();
    return list
      .map((p) => normalizeProject(p, []))
      .filter((p): p is NormalizedAuthoringProject => Boolean(p));
  });
}

export async function queryAuthoringProject(params: {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<NormalizedAuthoringProject | null> {
  return runWithChildSpan(
    "authoring.workspace.get_project",
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
      const project = await client.getProject(params.projectId);
      if (!project) return null;
      const snapshots = await client.listSnapshots(params.projectId).catch(() => []);
      return normalizeProject(project, snapshots);
    }
  );
}

export async function queryAuthoringConversations(params: {
  auth: ResolvedAuthoringAuth;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<NormalizedAuthoringThreadSummary[]> {
  return runWithChildSpan("authoring.workspace.list_conversations", {}, async () => {
    const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
    const threads = await client.listConversationHistory();
    return threads
      .map((t) => normalizeThreadSummary(t))
      .filter((t): t is NormalizedAuthoringThreadSummary => Boolean(t));
  });
}

export async function executeCreateAuthoringProject(params: {
  auth: ResolvedAuthoringAuth;
  title: string;
  scope?: string | null;
  initialCardsMapJson?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<NormalizedAuthoringProject> {
  return runWithChildSpan("authoring.workspace.create_project", {}, async () => {
    requireFullAccount(params.auth, "create a project");
    const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
    const initialCardsMap = params.initialCardsMapJson
      ? (JSON.parse(params.initialCardsMapJson) as CardsMap)
      : undefined;
    const project = await client.createProject({
      title: params.title?.trim() || "Untitled Card Project",
      scope: (params.scope as ProjectScope | undefined) ?? "SINGLE_CARD",
      initialCardsMap,
    });
    const normalized = normalizeProject(project, []);
    if (!normalized) {
      throw new Error("Could not create project.");
    }
    if (normalized.chatThread) {
      await broadcastConversationChange({
        actorSub: params.auth.userSub,
        type: "UPSERTED",
        thread: normalized.chatThread,
      });
    }
    return normalized;
  });
}

export async function executeCommitAuthoringProjectPatch(params: {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  expectedBaseRevisionId: string;
  restoreRevisionId?: string | null;
  patchesJson?: string | null;
  proposedCardsMapJson?: string | null;
  encounterSpecJson?: string | null;
  testsMapJson?: string | null;
  artAssignmentsJson?: string | null;
  summary?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<{
  ok: boolean;
  revision: NormalizedAuthoringRevision | null;
  project: NormalizedAuthoringProject | null;
  conflictJson: string | null;
}> {
  return runWithChildSpan(
    "authoring.workspace.commit_patch",
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      requireFullAccount(params.auth);
      if (!params.projectId || !params.expectedBaseRevisionId) {
        throw new Error("projectId and expectedBaseRevisionId are required.");
      }
      const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);

      if (params.restoreRevisionId) {
        const currentProject = await client.getProject(params.projectId);
        const target = currentProject?.revisions?.find(
          (r) => r.id === params.restoreRevisionId
        );
        if (!target) {
          throw new Error("Revision unavailable.");
        }
        const restored = await client.restoreRevision(
          params.projectId,
          params.expectedBaseRevisionId,
          target,
          `Restored revision #${target.revisionNumber}`
        );
        if (!restored.ok) {
          return {
            ok: false,
            revision: null,
            project: null,
            conflictJson: JSON.stringify(restored.conflict),
          };
        }
        const project = await broadcastProjectRefresh({
          gqlClient: client,
          projectId: params.projectId,
          type: "REVISION_UPDATED",
          actorSub: params.auth.userSub,
        });
        return {
          ok: true,
          revision: normalizeRevision(restored.revision, params.projectId),
          project,
          conflictJson: null,
        };
      }

      const proposedCardsMap = params.proposedCardsMapJson
        ? (JSON.parse(params.proposedCardsMapJson) as CardsMap)
        : undefined;
      const patches = params.patchesJson
        ? (JSON.parse(params.patchesJson) as Rfc6902PatchOp[])
        : [];
      const encounterSpec = params.encounterSpecJson
        ? (JSON.parse(params.encounterSpecJson) as RogueEncounterSpec)
        : undefined;
      const testsMap = params.testsMapJson
        ? (JSON.parse(params.testsMapJson) as TestsMap)
        : undefined;
      const artAssignments = params.artAssignmentsJson
        ? (JSON.parse(params.artAssignmentsJson) as Array<{
            cardKey: string;
            url?: string;
          }>)
        : undefined;

      if (artAssignments?.length) {
        const preview = await client.getSharedCardPreview({
          projectId: params.projectId,
          cardKey: artAssignments[0].cardKey,
        });
        if (!preview?.canEditProject) {
          throw new Error("FORBIDDEN: This project is unavailable for editing.");
        }
        if (preview.headRevisionId !== params.expectedBaseRevisionId) {
          throw new Error("CONFLICT: The project changed. Reload before assigning artwork.");
        }
        const missing = artAssignments.flatMap(({ cardKey, url }) => {
          const hash = proposedCardsMap?.[cardKey]?.artHash;
          return hash && !url ? [hash] : [];
        });
        const resolved = await resolveProjectArt(
          client,
          params.auth.userSub,
          params.projectId,
          missing
        );
        for (const { cardKey, url } of artAssignments) {
          const hash = proposedCardsMap?.[cardKey]?.artHash;
          if (hash) {
            await prepareAssignedArt(
              params.auth,
              url ?? resolved.get(hash)!,
              hash
            );
          }
        }
      }

      const result = await client.commitProjectPatch({
        projectId: params.projectId,
        expectedBaseRevisionId: params.expectedBaseRevisionId,
        patches,
        proposedCardsMap,
        encounterSpec,
        testsMap,
        summary: params.summary ?? "Updated project cards",
      });
      if (!result.ok) {
        return {
          ok: false,
          revision: null,
          project: null,
          conflictJson: JSON.stringify(result.conflict),
        };
      }
      const project = await broadcastProjectRefresh({
        gqlClient: client,
        projectId: params.projectId,
        type: "REVISION_UPDATED",
        actorSub: params.auth.userSub,
      });
      return {
        ok: true,
        revision: normalizeRevision(result.revision, params.projectId),
        project,
        conflictJson: null,
      };
    }
  );
}

export async function executeCreateAuthoringThread(params: {
  auth: ResolvedAuthoringAuth;
  projectId: string;
  title?: string | null;
  activeRevisionId?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<NormalizedAuthoringThreadSummary> {
  return runWithChildSpan(
    "authoring.workspace.create_thread",
    { attributes: { "spellsource.project_id": params.projectId } },
    async () => {
      requireFullAccount(params.auth, "start a conversation");
      if (!params.projectId) throw new Error("projectId is required.");
      const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
      const [created, project] = await Promise.all([
        client.createChatThread({
          projectId: params.projectId,
          title: params.title ?? undefined,
          activeRevisionId: params.activeRevisionId ?? null,
        }),
        client.getProject(params.projectId).catch(() => null),
      ]);
      const summary = normalizeThreadSummary(created, project?.title)!;
      await Promise.all([
        broadcastConversationChange({
          actorSub: params.auth.userSub,
          type: "UPSERTED",
          thread: summary,
        }),
        broadcastProjectRefresh({
          gqlClient: client,
          projectId: params.projectId,
          type: "THREAD_UPDATED",
          threadId: summary.id,
          actorSub: params.auth.userSub,
        }),
      ]);
      return summary;
    }
  );
}

export async function executeRenameAuthoringThread(params: {
  auth: ResolvedAuthoringAuth;
  threadId: string;
  title: string;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<NormalizedAuthoringThreadSummary> {
  return runWithChildSpan(
    "authoring.workspace.rename_thread",
    { attributes: { "spellsource.thread_id": params.threadId } },
    async () => {
      requireFullAccount(params.auth, "rename a conversation");
      const trimmed = params.title?.trim() ?? "";
      if (!params.threadId || !trimmed) {
        throw new Error("threadId and non-empty title are required.");
      }
      const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
      const updated = await client.updateChatThread({
        threadId: params.threadId,
        title: trimmed,
      });
      const project = await client.getProject(updated.projectId).catch(() => null);
      const summary = normalizeThreadSummary(updated, project?.title)!;
      await Promise.all([
        broadcastConversationChange({
          actorSub: params.auth.userSub,
          type: "UPSERTED",
          thread: summary,
        }),
        broadcastProjectRefresh({
          gqlClient: client,
          projectId: updated.projectId,
          type: "THREAD_UPDATED",
          threadId: summary.id,
          actorSub: params.auth.userSub,
        }),
      ]);
      return summary;
    }
  );
}

export async function executeSwitchAuthoringThread(params: {
  auth: ResolvedAuthoringAuth;
  threadId: string;
  activeRevisionId?: string | null;
  activeSessionId?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<{
  thread: NormalizedAuthoringThreadSummary;
  messagesJson: string;
}> {
  return runWithChildSpan(
    "authoring.workspace.switch_thread",
    { attributes: { "spellsource.thread_id": params.threadId } },
    async () => {
      if (!params.threadId) throw new Error("threadId is required.");
      const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
      const thread =
        params.activeRevisionId !== undefined || params.activeSessionId !== undefined
          ? await client.updateChatThread({
              threadId: params.threadId,
              activeRevisionId: params.activeRevisionId,
              activeSessionId: params.activeSessionId,
            })
          : await client.getChatThread(params.threadId);
      if (!thread) throw new Error("Conversation not found.");
      const messages = await client.getThreadMessages(params.threadId);
      return {
        thread: normalizeThreadSummary(thread)!,
        messagesJson: JSON.stringify(messages),
      };
    }
  );
}

export async function executeArchiveAuthoringThread(params: {
  auth: ResolvedAuthoringAuth;
  threadId: string;
  projectId?: string | null;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<NormalizedAuthoringThreadSummary> {
  return runWithChildSpan(
    "authoring.workspace.archive_thread",
    { attributes: { "spellsource.thread_id": params.threadId } },
    async () => {
      requireFullAccount(params.auth, "archive a conversation");
      if (!params.threadId) throw new Error("threadId is required.");
      const client = params.gqlClient ?? new AuthoringGraphQLDataClient(params.auth);
      const updated = await client.updateChatThread({
        threadId: params.threadId,
        isArchived: true,
      });
      const summary = normalizeThreadSummary(updated)!;
      const targetProjectId = params.projectId || updated.projectId;
      await Promise.all([
        broadcastConversationChange({
          actorSub: params.auth.userSub,
          type: "ARCHIVED",
          thread: summary,
          removedThreadId: summary.id,
        }),
        targetProjectId
          ? broadcastProjectRefresh({
              gqlClient: client,
              projectId: targetProjectId,
              type: "THREAD_UPDATED",
              threadId: summary.id,
              actorSub: params.auth.userSub,
            })
          : Promise.resolve(null),
      ]);
      return summary;
    }
  );
}

export async function executeAuthoringProjectAction(params: {
  auth: ResolvedAuthoringAuth;
  operation: string;
  payloadJson: string;
  gqlClient?: AuthoringGraphQLDataClient;
}): Promise<Record<string, unknown>> {
  return runWithChildSpan(
    `authoring.workspace.action.${params.operation}`,
    {},
    async () => {
      const { auth, operation } = params;
      if (auth.isGuest && GUEST_BLOCKED_PROJECT_OPS.has(operation)) {
        return {
          status: 403,
          error: "Sign in with a full Spellsource account to edit or save changes.",
        };
      }
      const body = (params.payloadJson ? JSON.parse(params.payloadJson) : {}) as {
        threadId?: string;
        toolCallId?: string;
        sourceMessageId?: string;
        defaultStyleSheetArtHash?: string | null;
        defaultPaletteHexes?: string[];
        title?: string;
        hierarchyJson?: string;
        statusVisualJson?: string;
        projectId?: string;
        boardPath?: string;
        webgl?: boolean;
        resumeToken?: string;
        previousResumeToken?: string;
        opponentLobby?: string;
        deckId?: string;
        queueId?: string;
        botDeckId?: string;
        sourceProjectId?: string;
        cardKey?: string;
        isShared?: boolean;
        sharedCardKey?: string | null;
        revisionId?: string;
        expectedBaseRevisionId?: string;
        mode?: LiveSessionMode;
        scenario?: Record<string, unknown>;
        fromSnapshotId?: string;
        compatibilityMode?: SnapshotCompatibilityMode;
        sessionId?: string;
        steerAction?:
          | "DRAW_OR_INJECT_CARD"
          | "SET_PLAYER_RESOURCES"
          | "REMOVE_OR_DAMAGE_ENTITY"
          | "SET_OPPONENT_MODE"
          | "ADVANCE_BOT_STEP"
          | "FORCE_ACTION_INDEX";
        steerPayload?: Record<string, unknown>;
        snapshotLabel?: string;
        actionIndex?: number;
        snapshotId?: string;
        enabled?: boolean;
        cardsManifestJson?: CardsMap;
        includeArchived?: boolean;
      };

      const gqlClient = params.gqlClient ?? new AuthoringGraphQLDataClient(auth);
      const { userSub, accessToken } = auth;

      try {
        if (operation === "preview_board") {
          if (typeof body.boardPath !== "string") return {status:400, error:"Choose a board recipe."};
          const {prepareBoardPreview} = await import("./battlefield-layout");
          try {
            return {status:200, board:await prepareBoardPreview(auth, body.boardPath)};
          } catch {
            return {status:422, error:"Check the board and layout files in your workspace."};
          }
        }

        if (operation === "preview_combat") {
          if (!body.projectId || !body.scenario || typeof body.scenario !== "object") {
            return { status: 400, error: "Choose a project and a combat position." };
          }
          const scenario = JSON.stringify(body.scenario);
          if (scenario.length > 49152) {
            return { status: 413, error: "Combat scenario payload too large." };
          }
          const { previewAuthoringCombat } = await gqlClient.executeGraphQL<{
            previewAuthoringCombat: string;
          }>(
            `mutation PreviewAuthoringCombat($projectId: String!, $scenario: String!) {
              previewAuthoringCombat(projectId: $projectId, scenario: $scenario)
            }`,
            { projectId: body.projectId, scenario }
          );
          return { status: 200, ...(JSON.parse(previewAuthoringCombat) as Record<string, unknown>) };
        }

        if (operation === "match_state" || operation === "match_action") {
          if (
            !body.sessionId ||
            (operation === "match_action" && !Number.isInteger(body.actionIndex))
          ) {
            return { status: 400, error: "Invalid match request" };
          }
          const match =
            operation === "match_state"
              ? await gqlClient.getAuthoringMatchState({ sessionId: body.sessionId })
              : await gqlClient.playAuthoringMatchAction({
                  sessionId: body.sessionId,
                  playerSecret: "",
                  actionIndex: body.actionIndex!,
                });
          return match
            ? { status: 200, match }
            : { status: 404, error: "Match unavailable" };
        }

        if (operation === "validate_vfx") {
          if (body.statusVisualJson !== undefined && body.hierarchyJson !== undefined) {
            throw new VfxValidationError("Check one hierarchy or status visual per request.");
          }
          const result =
            body.statusVisualJson !== undefined
              ? await validateStatusVisualJson(body.statusVisualJson)
              : await validateVfxJson(body.hierarchyJson, body.cardKey);
          return { status: 200, ...(result as unknown as Record<string, unknown>) };
        }

        if (operation === "set_snapshot_play_link") {
          if (!body.snapshotId || typeof body.enabled !== "boolean") {
            return { status: 400, error: "Snapshot and sharing state required" };
          }
          const data = await gqlClient.executeGraphQL<{
            setSnapshotPlayLink: { json: { inviteId?: string | null; token: string | null } };
          }>(
            `mutation SnapshotPlayLink($input: SetSnapshotPlayLinkInput!) { setSnapshotPlayLink(input: $input) { json } }`,
            { input: { snapshot: body.snapshotId, enabled: body.enabled } }
          );
          const inviteId =
            data.setSnapshotPlayLink.json?.inviteId ??
            data.setSnapshotPlayLink.json?.token ??
            null;
          if (inviteId && body.enabled) {
            await getAuthoringSharingService()
              .resolveShareLinkAsync(inviteId, auth)
              .catch(() => undefined);
          } else if (!body.enabled) {
            await getAuthoringSharingService()
              .revokeSnapshotInvitesInFga(body.snapshotId, auth)
              .catch(() => undefined);
          }
          return { status: 200, ...data.setSnapshotPlayLink.json };
        }

        if (operation === "submit_treasure") {
          if (!body.revisionId || !body.cardKey) {
            return { status: 400, error: "Choose a saved card to submit" };
          }
          const submission = await gqlClient.submitRogueTreasure(
            body.revisionId,
            body.cardKey
          );
          return { status: 200, submission };
        }

        if (operation === "set_sharing") {
          if (!body.projectId || typeof body.isShared !== "boolean") {
            return { status: 400, error: "projectId and boolean isShared are required" };
          }
          const project = await gqlClient.setProjectSharing({
            projectId: body.projectId,
            isShared: body.isShared,
            sharedCardKey: body.sharedCardKey ?? null,
          });
          await broadcastProjectRefresh({
            gqlClient,
            projectId: body.projectId,
            type: "PROJECT_UPDATED",
            actorSub: userSub,
          });
          return { status: 200, project };
        }

        if (operation === "set_style_config") {
          if (!body.projectId) {
            return { status: 400, error: "projectId is required" };
          }
          const project = await gqlClient.setProjectStyleConfig({
            projectId: body.projectId,
            defaultStyleSheetArtHash: body.defaultStyleSheetArtHash ?? null,
            defaultPaletteHexes: body.defaultPaletteHexes,
          });
          await broadcastProjectRefresh({
            gqlClient,
            projectId: body.projectId,
            type: "PROJECT_UPDATED",
            actorSub: userSub,
          });
          return { status: 200, project };
        }

        if (operation === "fork_shared_project") {
          if (!body.sourceProjectId) {
            return { status: 400, error: "sourceProjectId is required" };
          }
          const project = await gqlClient.forkSharedProject({
            sourceProjectId: body.sourceProjectId,
            cardKey: body.cardKey ?? null,
            newTitle: body.title ?? null,
          });
          return { status: 201, project };
        }

        if (operation === "resume_match") {
          const resumed = await resolveResumedMatchSeat(
            gqlClient,
            accessToken,
            body.resumeToken,
            { ...body, operation }
          );
          return resumed;
        }

        if (operation === "start_constructed_bot_match") {
          if (!body.deckId) {
            return {
              status: 400,
              error: "A deck is required to play a constructed match.",
            };
          }
          const sourceMessageId = await awaitMatchSetup(gqlClient, userSub, {
            ...body,
            operation,
          });
          const currentGame = () =>
            gqlClient.executeGraphQL<{ isInMatch?: string }>("query { isInMatch }");
          const activeGame = (await currentGame()).isInMatch;
          const prior = await readMatchReceipt(accessToken, body.previousResumeToken);
          if (activeGame && sourceMessageId && !prior) {
            const { recoverWorkshopQueueSeat: archiveId } =
              await gqlClient.executeGraphQL<{ recoverWorkshopQueueSeat?: string }>(
                "query RecoverQueueSeat($msg:UUID!,$tool:String!,$game:String!){recoverWorkshopQueueSeat(targetMessage:$msg,toolCall:$tool,activeGame:$game)}",
                { msg: sourceMessageId, tool: body.toolCallId, game: activeGame }
              );
            if (archiveId) {
              return {
                status: 200,
                session: { serverGameId: activeGame },
                archiveId,
                ...(await matchCredentials(accessToken, { serverGameId: activeGame })),
              };
            }
          }
          if (activeGame && !prior?.sessionId && prior?.serverGameId === activeGame) {
            const result = await gqlClient.executeGraphQL<{ concedeGame: boolean }>(
              "mutation { concedeGame }"
            );
            if (!result.concedeGame) {
              throw new Error("Could not finish the previous match.");
            }
          } else if (activeGame) {
            return {
              status: 409,
              error: "Finish your current match before starting another constructed match.",
            };
          }
          if (sourceMessageId) {
            const startedAt = Date.now();
            const { queueWorkshopMatch } = await gqlClient.executeGraphQL<{
              queueWorkshopMatch: { uuid: string };
            }>(
              "mutation QueueWorkshopMatch($input:QueueWorkshopMatchInput!){queueWorkshopMatch(input:$input){uuid}}",
              {
                input: {
                  targetMessage: sourceMessageId,
                  targetThread: body.threadId,
                  toolCall: body.toolCallId,
                  selectedQueue: body.queueId ?? "quickPlay",
                },
              }
            );
            const archive = queueWorkshopMatch.uuid;
            const deadline = Date.now() + 40_000;
            do {
              const { workshopQueueGame: gameId } = await gqlClient.executeGraphQL<{
                workshopQueueGame?: string;
              }>(
                "query WorkshopQueueGame($archive:UUID!){workshopQueueGame(archive:$archive)}",
                { archive }
              );
              if (gameId) {
                await recordWorkshopMatchSpan(archive, "workshop.match.start", startedAt);
                return {
                  status: 200,
                  session: { serverGameId: gameId },
                  archiveId: archive,
                  ...(await matchCredentials(accessToken, { serverGameId: gameId })),
                };
              }
              await new Promise((resolve) => setTimeout(resolve, 250));
            } while (Date.now() < deadline);
            throw new MatchOriginError(
              "Matchmaking is still preparing your game. Press Play again to reconnect."
            );
          }
          const launch = await gqlClient.startConstructedBotMatch({
            deckId: body.deckId,
            botDeckId: body.botDeckId,
            queueId: body.queueId,
          });
          if (!launch.enqueued) {
            throw new Error("The matchmaking queue declined the deck.");
          }
          const match = launch.session;
          const timeout = Date.now() + 40_000;
          while (!match && Date.now() < timeout) {
            const { isInMatch } = await currentGame();
            if (isInMatch && isInMatch !== activeGame) {
              return {
                status: 200,
                session: { serverGameId: isInMatch },
                ...(await matchCredentials(accessToken, { serverGameId: isInMatch })),
              };
            }
            await new Promise((done) => setTimeout(done, 1000));
          }
          if (!match) {
            throw new Error("The matchmaking queue did not supply a game in time.");
          }
          return {
            status: 200,
            session: match,
            ...(await matchCredentials(accessToken, match)),
          };
        }

        if (operation === "start_match") {
          const setup = matchStart.safeParse(body);
          if (!setup.success) {
            return {
              status: 400,
              error:
                "Incomplete match setup. Ask for a new Play button with both players, hands, decks, resources and a seed.",
              issues: setup.error.issues,
            };
          }
          const sourceMessageId = await awaitMatchSetup(
            gqlClient,
            userSub,
            { ...body, operation },
            { isGuest: auth.isGuest }
          );
          const scenario = setup.data.scenario;
          if (body.opponentLobby) {
            const previous = await readMatchReceipt(
              accessToken,
              body.previousResumeToken
            );
            if (!body.projectId || (body.previousResumeToken && !previous?.sessionId)) {
              return { status: 400, error: "Invalid opponent lobby state." };
            }
            const deck = await selectedDeck(
              body.opponentLobby,
              userSub,
              previous?.sessionId ?? preparedSession(body.projectId)
            );
            if (!deck || (await publishedSeat(body.opponentLobby))) {
              return { status: 409, error: "This invitation is unavailable." };
            }
            if (!("keepSeat" in deck)) {
              if (!scenario || body.fromSnapshotId) {
                return { status: 400, error: "Scenario required for opponent deck." };
              }
              const { heroClass, heroCardId, heroPowerCardId, handCardIds, deckCardIds } =
                deck;
              scenario.player1 = {
                ...scenario.player1,
                heroClass,
                heroCardId,
                heroPowerCardId,
                handCardIds,
                deckCardIds,
              };
            }
          }
          const matchSession = await gqlClient.startAuthoringMatch({
            projectId: body.projectId!,
            revisionId: body.expectedBaseRevisionId!,
            mode: setup.data.mode,
            scenario,
            fromSnapshotId: body.fromSnapshotId,
            compatibilityMode: body.compatibilityMode,
          });
          const allowReadOnlyViewer =
            auth.isGuest ||
            Boolean(
              body.threadId &&
                !(
                  await getAuthoringSharingService().getConversationAccess(
                    userSub,
                    body.threadId,
                    auth
                  )
                ).canEdit
            );
          try {
            await recordMatchOrigin(
              gqlClient,
              matchSession.id,
              { ...body, sourceMessageId },
              { allowReadOnlyViewer }
            );
          } catch (error) {
            if (matchSession.playerSecret) {
              await gqlClient.executeGraphQL(
                "mutation RetireUnboundSeat($id:String!,$secret:String!) { retireAuthoringMatch(sessionId:$id,playerSecret:$secret) }",
                { id: matchSession.id, secret: matchSession.playerSecret }
              );
            }
            throw error;
          }
          await retirePreviousMatch(
            gqlClient,
            accessToken,
            body.previousResumeToken,
            matchSession.id
          );
          return {
            status: 200,
            session: matchSession,
            ...(body.webgl === true
              ? await matchCredentials(accessToken, matchSession, body.opponentLobby)
              : {}),
          };
        }

        if (operation === "steer_match") {
          const outcome = await gqlClient.steerAuthoringMatch({
            sessionId: body.sessionId ?? "active",
            action: body.steerAction ?? "DRAW_OR_INJECT_CARD",
            payload: body.steerPayload ?? {},
          });
          return { status: 200, ...(outcome as unknown as Record<string, unknown>) };
        }

        if (operation === "save_snapshot") {
          const snapshot = await gqlClient.saveAuthoringSnapshot({
            projectId: body.projectId!,
            pinnedRevisionId: body.expectedBaseRevisionId!,
            sessionId: body.sessionId,
            label: body.snapshotLabel ?? "Saved Board Snapshot",
            cardsManifestJson: body.cardsManifestJson ?? {},
          });
          await broadcastProjectRefresh({
            gqlClient,
            projectId: body.projectId!,
            type: "SNAPSHOT_SAVED",
            actorSub: userSub,
          });
          return { status: 201, snapshot };
        }

        if (operation === "list_threads") {
          if (!body.projectId) {
            return { status: 400, error: "projectId is required" };
          }
          const threads = await gqlClient.listChatThreads(
            body.projectId,
            Boolean(body.includeArchived)
          );
          return { status: 200, threads };
        }

        return { status: 400, error: `Unsupported project operation '${operation}'` };
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        if (e instanceof VfxValidationError) {
          return { status: 422, error: msg };
        }
        if (e instanceof MatchOriginError) {
          return { status: 409, error: msg };
        }
        if (
          /Card unavailable for submission|Project not found|private|unauthorized|permission|row-level security|42501/i.test(
            msg
          )
        ) {
          return {
            status: 403,
            error: "You don’t have access to this project or match.",
          };
        }
        recordFailure(e);
        return {
          status: 500,
          error: /startAuthoringMatch|authoringMatchState/.test(msg)
            ? sanitizeWorkshopErrorText(msg, "match")
            : "Workshop could not complete the request. Please try again.",
        };
      }
    }
  );
}
