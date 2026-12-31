import { validateStatusVisualJson, validateVfxJson, VfxValidationError } from "../../../server/authoring/vfx-save";
import {preparedSession, publishedSeat, selectedDeck} from "../../../server/authoring/opponent-decks";
import {recordFailure, exposeMatchTrace} from "../../../server/telemetry/tracing";
import {sanitizeWorkshopErrorText} from "../../../lib/authoring-error-display";
import { matchStart } from "../../../server/authoring/core/match-setup";
import {resolveProjectArt} from "../../../server/authoring/project-art";
import {recordWorkshopMatchSpan} from "../../../server/authoring/workshop-match-trace";
import {prepareAssignedArt} from "../../../server/authoring/art-proposals";
import { awaitMatchSetup, MatchOriginError, matchCredentials, recordMatchOrigin, resumeMatch, retirePreviousMatch, readMatchReceipt } from "../../../server/authoring/match-receipt";
import type { NextApiRequest, NextApiResponse } from "next";
import type {
  CardsMap,
  LiveSessionMode,
  ProjectScope,
  Rfc6902PatchOp,
  RogueEncounterSpec,
  SnapshotCompatibilityMode,
  TestsMap,
} from "../../../lib/authoring-types";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import {
  parseNextApiJsonBody,
  requireAuthoringApiAuth,
} from "../../../server/authoring/request-auth";
import { getAuthoringSharingService } from "../../../server/authoring/sharing-service";

export default async function authoringProjectsHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const auth = await requireAuthoringApiAuth(req, res, {
    allowDevAnonymous: true,
  });
  if (!auth) return;
  const { userSub, accessToken } = auth;

  const gqlClient = new AuthoringGraphQLDataClient({ userSub, accessToken });

  if (req.method === "POST") exposeMatchTrace(res);
  try {
    if (req.method === "GET") {
      if (req.query?.view === "conversations") {
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).json({threads: await gqlClient.listConversationHistory()});
        return;
      }
      const projectId = Array.isArray(req.query.projectId)
        ? req.query.projectId[0]
        : req.query.projectId;
      if (projectId) {
        const project = await gqlClient.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: "Project not found" });
          return;
        }
        const snapshots = await gqlClient.listSnapshots(projectId);
        res.status(200).json({ project, snapshots });
        return;
      }
      const projects = await gqlClient.listProjects();
      res.status(200).json({ projects });
      return;
    }

    if (req.method === "POST") {
      const body = parseNextApiJsonBody<{
        operation?:
          | "create_project"
          | "commit_patch"
          | "validate_vfx"
          | "submit_treasure"
          | "set_sharing"
          | "set_style_config"
          | "fork_shared_project"
          | "match_state"
          | "match_action"
          | "resume_match"
          | "start_constructed_bot_match"
          | "preview_combat"
          | "start_match"
          | "steer_match"
          | "save_snapshot"
          | "set_snapshot_play_link"
          | "list_threads"
          | "create_thread"
          | "rename_thread"
          | "switch_thread"
          | "archive_thread";
        action?:
          | "list_threads"
          | "create_thread"
          | "rename_thread"
          | "switch_thread"
          | "archive_thread";
        threadId?: string;
        toolCallId?: string;
        sourceMessageId?: string;
        artAssignments?: Array<{cardKey: string; url?: string}>;
        activeRevisionId?: string | null;
        activeSessionId?: string | null;
        includeArchived?: boolean;
        defaultStyleSheetArtHash?: string | null;
        defaultPaletteHexes?: string[];
        title?: string;
        scope?: ProjectScope;
        initialCardsMap?: CardsMap;
        hierarchyJson?: string;
        statusVisualJson?: string;
        projectId?: string;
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
        restoreRevisionId?: string;
        patches?: Rfc6902PatchOp[];
        proposedCardsMap?: CardsMap;
        encounterSpec?: RogueEncounterSpec | null;
        testsMap?: TestsMap;
        summary?: string;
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
      }>(req);

      const op = body.operation ?? body.action ?? "create_project";
      const guestBlockedOps = new Set([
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
      if (auth.isGuest && guestBlockedOps.has(op)) {
        res.status(403).json({
          error: "Sign in with a full Spellsource account to edit or save changes.",
        });
        return;
      }

      if (op === "preview_combat") {
        if (!body.projectId || !body.scenario || typeof body.scenario !== "object") {
          return res.status(400).json({error: "Choose a project and a combat position."});
        }
        const scenario = JSON.stringify(body.scenario);
        if (scenario.length > 49152) return res.status(413).end();
        res.setHeader("Cache-Control", "private, no-store");
        const {previewAuthoringCombat} = await gqlClient.executeGraphQL<{previewAuthoringCombat: string}>(
          `mutation PreviewAuthoringCombat($projectId: String!, $scenario: String!) {
            previewAuthoringCombat(projectId: $projectId, scenario: $scenario)
          }`,
          {projectId: body.projectId, scenario},
        );
        return res.status(200).json(JSON.parse(previewAuthoringCombat));
      }

      if (op === "match_state" || op === "match_action") {
        if (!body.sessionId || (op === "match_action" && !Number.isInteger(body.actionIndex))) {
          return res.status(400).json({error: "Invalid match request"});
        }
        const match = op === "match_state" ? await gqlClient.getAuthoringMatchState({sessionId:body.sessionId})
          : await gqlClient.playAuthoringMatchAction({sessionId:body.sessionId, playerSecret:"", actionIndex:body.actionIndex!});
        return match ? res.json({match}) : res.status(404).json({error:"Match unavailable"});
      }

      if (op === "validate_vfx") {
        if (body.statusVisualJson !== undefined && body.hierarchyJson !== undefined) {
          throw new VfxValidationError("Check one hierarchy or status visual per request.");
        }
        const result = body.statusVisualJson !== undefined
          ? await validateStatusVisualJson(body.statusVisualJson)
          : await validateVfxJson(body.hierarchyJson, body.cardKey);
        res.status(200).json(result);
        return;
      }

      if (op === "create_project") {
        const project = await gqlClient.createProject({
          title: body.title?.trim() || "Untitled Card Project",
          scope: body.scope ?? "SINGLE_CARD",
          initialCardsMap: body.initialCardsMap,
        });
        res.status(201).json({ project });
        return;
      }

      if (op === "set_snapshot_play_link") {
        if (!body.snapshotId || typeof body.enabled !== "boolean") {
          res.status(400).json({ error: "Snapshot and sharing state required" });
          return;
        }
        const data = await gqlClient.executeGraphQL<{
          setSnapshotPlayLink: { json: { inviteId?: string | null; token: string | null } };
        }>(
          `mutation SnapshotPlayLink($input: SetSnapshotPlayLinkInput!) { setSnapshotPlayLink(input: $input) { json } }`,
          { input: { snapshot: body.snapshotId, enabled: body.enabled } }
        );
        const inviteId =
          data.setSnapshotPlayLink.json?.inviteId ?? data.setSnapshotPlayLink.json?.token ?? null;
        if (inviteId && body.enabled) {
          await getAuthoringSharingService()
            .resolveShareLinkAsync(inviteId, auth)
            .catch(() => undefined);
        } else if (!body.enabled) {
          await getAuthoringSharingService()
            .revokeSnapshotInvitesInFga(body.snapshotId, auth)
            .catch(() => undefined);
        }
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).json(data.setSnapshotPlayLink.json);
        return;
      }

      if (op === "commit_patch") {
        if (!body.projectId || !body.expectedBaseRevisionId) {
          res.status(400).json({ error: "projectId and expectedBaseRevisionId are required" });
          return;
        }
        if (body.restoreRevisionId) {
          const project = await gqlClient.getProject(body.projectId);
          const target = project?.revisions?.find(r => r.id === body.restoreRevisionId);
          if (!target) return res.status(404).json({error: "Revision unavailable"});
          const result = await gqlClient.restoreRevision(body.projectId, body.expectedBaseRevisionId, target,
            `Restored revision #${target.revisionNumber}`);
          if (!result.ok) return res.status(409).json({conflict: result.conflict});
          return res.json({revision: result.revision});
        }
        if (body.artAssignments?.length) {
          const project = await gqlClient.getSharedCardPreview({projectId: body.projectId, cardKey: body.artAssignments[0].cardKey});
          if (!project?.canEditProject) return res.status(403).json({error:"This project is unavailable for editing."});
          if (project.headRevisionId !== body.expectedBaseRevisionId) return res.status(409).json({error:"The project changed. Reload before assigning artwork."});
          const missing = body.artAssignments.flatMap(({cardKey,url}) => {
            const hash = body.proposedCardsMap?.[cardKey]?.artHash;
            return hash && !url ? [hash] : [];
          });
          const resolved = await resolveProjectArt(gqlClient, userSub, body.projectId, missing);
          for (const {cardKey, url} of body.artAssignments) {
            const hash = body.proposedCardsMap?.[cardKey]?.artHash;
            if (hash) await prepareAssignedArt(auth, url ?? resolved.get(hash)!, hash);
          }
        }
        const result = await gqlClient.commitProjectPatch({
          projectId: body.projectId,
          expectedBaseRevisionId: body.expectedBaseRevisionId,
          patches: body.patches ?? [],
          proposedCardsMap: body.proposedCardsMap,
          encounterSpec: body.encounterSpec,
          testsMap: body.testsMap,
          summary: body.summary ?? "Updated project cards",
        });
        if (!result.ok) {
          res.status(409).json({ conflict: result.conflict });
          return;
        }
        res.status(200).json({ revision: result.revision });
        return;
      }

      if (op === "submit_treasure") {
        if (!body.revisionId || !body.cardKey) {
          res.status(400).json({ error: "Choose a saved card to submit" });
          return;
        }
        const submission = await gqlClient.submitRogueTreasure(body.revisionId, body.cardKey);
        res.status(200).json({ submission });
        return;
      }

      if (op === "set_sharing") {
        if (!body.projectId || typeof body.isShared !== "boolean") {
          res.status(400).json({ error: "projectId and boolean isShared are required" });
          return;
        }
        try {
          const project = await gqlClient.setProjectSharing({
            projectId: body.projectId,
            isShared: body.isShared,
            sharedCardKey: body.sharedCardKey ?? null,
          });
          res.status(200).json({ project });
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/owner|permission|unauthorized|not found|42501/i.test(msg)) {
            res.status(403).json({ error: "You don’t have access to this project or match." });
            return;
          }
          throw err;
        }
      }

      if (op === "set_style_config") {
        if (!body.projectId) {
          res.status(400).json({ error: "projectId is required" });
          return;
        }
        const project = await gqlClient.setProjectStyleConfig({
          projectId: body.projectId,
          defaultStyleSheetArtHash: body.defaultStyleSheetArtHash ?? null,
          defaultPaletteHexes: body.defaultPaletteHexes,
        });
        res.status(200).json({ project });
        return;
      }

      if (op === "fork_shared_project") {
        if (!body.sourceProjectId) {
          res.status(400).json({ error: "sourceProjectId is required" });
          return;
        }
        try {
          const project = await gqlClient.forkSharedProject({
            sourceProjectId: body.sourceProjectId,
            cardKey: body.cardKey ?? null,
            newTitle: body.title ?? null,
          });
          res.status(201).json({ project });
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/private|not found|permission|unauthorized|42501/i.test(msg)) {
            res.status(403).json({ error: "You don’t have access to this project or match." });
            return;
          }
          throw err;
        }
      }

      if (op === "resume_match") {
        await resumeMatch(gqlClient, accessToken, body.resumeToken, res, body);
        return;
      }

      if (op === "start_constructed_bot_match") {
        if (!body.deckId) {
          res.status(400).json({ error: "A deck is required to play a constructed match." });
          return;
        }
        const sourceMessageId = await awaitMatchSetup(gqlClient,userSub,body);
        const currentGame = () => gqlClient.executeGraphQL<{ isInMatch?: string }>("query { isInMatch }");
        const activeGame = (await currentGame()).isInMatch;
        const prior = await readMatchReceipt(accessToken, body.previousResumeToken);
        if (activeGame && sourceMessageId && !prior) {
          const {recoverWorkshopQueueSeat:archiveId} = await gqlClient.executeGraphQL<{recoverWorkshopQueueSeat?:string}>(
            "query RecoverQueueSeat($msg:UUID!,$tool:String!,$game:String!){recoverWorkshopQueueSeat(targetMessage:$msg,toolCall:$tool,activeGame:$game)}",
            {msg:sourceMessageId,tool:body.toolCallId,game:activeGame});
          if (archiveId) {
            res.setHeader("Cache-Control","private, no-store");
            res.status(200).json({session:{serverGameId:activeGame},archiveId,...await matchCredentials(accessToken,{serverGameId:activeGame})});
            return;
          }
        }
        if (activeGame && !prior?.sessionId && prior?.serverGameId === activeGame) {
          const result = await gqlClient.executeGraphQL<{concedeGame: boolean}>("mutation { concedeGame }");
          if (!result.concedeGame) throw new Error("Could not finish the previous match.");
        } else if (activeGame) {
          res.status(409).json({ error: "Finish your current match before starting another constructed match." });
          return;
        }
        if (sourceMessageId) {
          const startedAt = Date.now();
          const {queueWorkshopMatch} = await gqlClient.executeGraphQL<{queueWorkshopMatch:{uuid:string}}>(
            "mutation QueueWorkshopMatch($input:QueueWorkshopMatchInput!){queueWorkshopMatch(input:$input){uuid}}",
            {input:{targetMessage:sourceMessageId,targetThread:body.threadId,toolCall:body.toolCallId,selectedQueue:body.queueId ?? "quickPlay"}});
          const archive = queueWorkshopMatch.uuid;
          const deadline = Date.now() + 40_000;
          do {
            const {workshopQueueGame:gameId} = await gqlClient.executeGraphQL<{workshopQueueGame?:string}>(
              "query WorkshopQueueGame($archive:UUID!){workshopQueueGame(archive:$archive)}",{archive});
            if (gameId) {
              await recordWorkshopMatchSpan(archive,"workshop.match.start",startedAt);
              res.setHeader("Cache-Control","private, no-store");
              res.status(200).json({session:{serverGameId:gameId},archiveId:archive,
                ...await matchCredentials(accessToken,{serverGameId:gameId})});
              return;
            }
            await new Promise(resolve => setTimeout(resolve,250));
          } while (Date.now() < deadline);
          throw new MatchOriginError("Matchmaking is still preparing your game. Press Play again to reconnect.");
        }
        const launch = await gqlClient.startConstructedBotMatch({
          deckId: body.deckId, botDeckId: body.botDeckId, queueId: body.queueId,
        });
        if (!launch.enqueued) throw new Error("The matchmaking queue declined the deck.");
        const match = launch.session;
        const timeout = Date.now() + 40_000;
        while (!match && Date.now() < timeout) {
          const { isInMatch } = await currentGame();
          if (isInMatch && isInMatch !== activeGame) {
            res.setHeader("Cache-Control", "private, no-store");
            res.status(200).json({ session: { serverGameId: isInMatch }, ...await matchCredentials(accessToken, {serverGameId: isInMatch}) });
            return;
          }
          await new Promise(done => setTimeout(done, 1000));
        }
        if (!match) throw new Error("The matchmaking queue did not supply a game in time.");
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).json({ session: match, ...await matchCredentials(accessToken, match) });
        return;
      }

      if (op === "start_match") {
        const setup = matchStart.safeParse(body);
        if (!setup.success) {
          return res.status(400).json({error: "Incomplete match setup. Ask for a new Play button with both players, hands, decks, resources and a seed.", issues: setup.error.issues});
        }
        const sourceMessageId = await awaitMatchSetup(gqlClient, userSub, body, {
          isGuest: auth.isGuest,
        });
        const scenario = setup.data.scenario;
        if (body.opponentLobby) {
          const previous = await readMatchReceipt(accessToken,body.previousResumeToken);
          if (!body.projectId || (body.previousResumeToken && !previous?.sessionId)) return res.status(400).end();
          const deck = await selectedDeck(body.opponentLobby,userSub,previous?.sessionId ?? preparedSession(body.projectId));
          if (!deck || await publishedSeat(body.opponentLobby)) return res.status(409).json({error:"This invitation is unavailable."});
          if (!("keepSeat" in deck)) {
            if (!scenario || body.fromSnapshotId) return res.status(400).end();
            const {heroClass,heroCardId,heroPowerCardId,handCardIds,deckCardIds}=deck;
            scenario.player1 = {...scenario.player1,heroClass,heroCardId,heroPowerCardId,handCardIds,deckCardIds};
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
              !(await getAuthoringSharingService().getConversationAccess(userSub, body.threadId, auth))
                .canEdit
          );
        try {
          await recordMatchOrigin(
            gqlClient,
            matchSession.id,
            { ...body, sourceMessageId },
            { allowReadOnlyViewer }
          );
        } catch (error) {
          if (matchSession.playerSecret) await gqlClient.executeGraphQL(
            "mutation RetireUnboundSeat($id:String!,$secret:String!) { retireAuthoringMatch(sessionId:$id,playerSecret:$secret) }",
            {id:matchSession.id, secret:matchSession.playerSecret}
          );
          throw error;
        }
        res.setHeader("Cache-Control", "private, no-store");
        await retirePreviousMatch(gqlClient, accessToken, body.previousResumeToken, matchSession.id);
        res.status(200).json({ session: matchSession, ...(body.webgl === true ? await matchCredentials(accessToken, matchSession, body.opponentLobby) : {}) });
        return;
      }

      if (op === "steer_match") {
        const outcome = await gqlClient.steerAuthoringMatch({
          sessionId: body.sessionId ?? "active",
          action: body.steerAction ?? "DRAW_OR_INJECT_CARD",
          payload: body.steerPayload ?? {},
        });
        res.status(200).json(outcome);
        return;
      }

      if (op === "save_snapshot") {
        const snapshot = await gqlClient.saveAuthoringSnapshot({
          projectId: body.projectId!,
          pinnedRevisionId: body.expectedBaseRevisionId!,
          sessionId: body.sessionId,
          label: body.snapshotLabel ?? "Saved Board Snapshot",
          cardsManifestJson: body.cardsManifestJson ?? {},
        });
        res.status(201).json({ snapshot });
        return;
      }

      if (op === "list_threads") {
        if (!body.projectId) {
          res.status(400).json({ error: "projectId is required" });
          return;
        }
        const threads = await gqlClient.listChatThreads(body.projectId, Boolean(body.includeArchived));
        res.status(200).json({ threads });
        return;
      }

      if (op === "create_thread") {
        if (!body.projectId) {
          res.status(400).json({ error: "projectId is required" });
          return;
        }
        const thread = await gqlClient.createChatThread({
          projectId: body.projectId,
          title: body.title,
          activeRevisionId: body.activeRevisionId ?? null,
        });
        const threads = await gqlClient.listChatThreads(body.projectId);
        res.status(201).json({ thread, threads });
        return;
      }

      if (op === "rename_thread") {
        if (!body.threadId || !body.title?.trim()) {
          res.status(400).json({ error: "threadId and non-empty title are required" });
          return;
        }
        const thread = await gqlClient.updateChatThread({
          threadId: body.threadId,
          title: body.title.trim(),
        });
        res.status(200).json({ thread });
        return;
      }

      if (op === "switch_thread") {
        if (!body.threadId) {
          res.status(400).json({ error: "threadId is required" });
          return;
        }
        const thread = body.activeRevisionId !== undefined || body.activeSessionId !== undefined
          ? await gqlClient.updateChatThread({threadId: body.threadId, activeRevisionId: body.activeRevisionId, activeSessionId: body.activeSessionId})
          : await gqlClient.getChatThread(body.threadId);
        if (!thread) return res.status(404).json({error: "Conversation not found"});
        const messages = await gqlClient.getThreadMessages(body.threadId);
        res.status(200).json({ thread, messages });
        return;
      }

      if (op === "archive_thread") {
        if (!body.threadId) {
          res.status(400).json({ error: "threadId is required" });
          return;
        }
        const thread = await gqlClient.updateChatThread({
          threadId: body.threadId,
          isArchived: true,
        });
        const remainingThreads = body.projectId
          ? await gqlClient.listChatThreads(body.projectId)
          : [];
        res.status(200).json({ thread, threads: remainingThreads });
        return;
      }
    }

    res.status(405).json({ error: "Method not allowed" });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof VfxValidationError) {
      res.status(422).json({error: msg});
      return;
    }
    if (e instanceof MatchOriginError) {
      res.status(409).json({error:msg});
      return;
    }
    if (/Card unavailable for submission|Project not found|unauthorized|permission|row-level security|42501/i.test(msg)) {
      res.status(403).json({ error: "You don’t have access to this project or match." });
      return;
    }
    recordFailure(e);
    res.status(500).json({ error: /startAuthoringMatch|authoringMatchState/.test(msg) ? sanitizeWorkshopErrorText(msg, "match") : "Workshop could not complete the request. Please try again." });
  }
}
