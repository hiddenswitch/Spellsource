import type { NextApiRequest, NextApiResponse } from "next";
import { sanitizeWorkshopErrorText } from "../../../lib/authoring-error-display";
import { getOptionalRedisClient } from "../../../lib/redis-client";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import {
  matchCredentials,
  readMatchReceipt,
  resumeMatch,
  retirePreviousMatch,
} from "../../../server/authoring/match-receipt";
import {
  fgaInvite,
  fgaMatchSession,
  fgaPrincipal,
  getAuthoringOpenFgaClient,
  isGuestUsername,
} from "../../../server/authoring/openfga-client";
import {
  offerDecks,
  playableDecks,
  preparedSession,
  publishedSeat,
  publishSeat,
  selectedDeck,
  selectDeck,
} from "../../../server/authoring/opponent-decks";
import {
  decodeJwtClaimsUnverified,
  requireAuthoringApiAuth,
} from "../../../server/authoring/request-auth";
import { getAuthoringSharingService } from "../../../server/authoring/sharing-service";
import { getServerConfig } from "../../../server/config";
import { exposeMatchTrace, recordFailure } from "../../../server/telemetry/tracing";
import {
  ensureKeycloakGuestNextAuthSession,
  getSessionDirect,
} from "../auth/[...nextauth]";

interface MatchInvitePayload {
  inviteId: string;
  kind: "workshop-opponent" | "workshop-choice";
  ticket: string;
  hostSub: string;
  matchTarget: string;
  expiresAt: string;
}

const MATCH_INVITE_TTL_SECONDS = 3600;
const MATCH_INVITE_KEY_PREFIX = "workshop:match-invite:";
const fallbackMatchInvites = new Map<string, MatchInvitePayload>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function matchInviteRedisKey(inviteId: string): string {
  return `${MATCH_INVITE_KEY_PREFIX}${inviteId}`;
}

async function createOpenFgaMatchInvite(params: {
  hostSub: string;
  hostAccessToken: string;
  projectId?: string | null;
  kind: "workshop-opponent" | "workshop-choice";
  ticket: string;
  matchSessionId?: string | null;
  lobbyId?: string | null;
}): Promise<string> {
  const expiresAt = new Date(Date.now() + MATCH_INVITE_TTL_SECONDS * 1000).toISOString();
  const matchTarget = params.matchSessionId || params.lobbyId || params.ticket;
  const sharing = getAuthoringSharingService();
  const record = await sharing.createOrUpdateShareLink({
    actorSub: params.hostSub,
    scope: params.kind === "workshop-choice" ? "MATCH_CHOICE" : "MATCH_OPPONENT",
    projectId: params.projectId ?? "",
    matchSessionId: params.matchSessionId ?? null,
    lobbyId: params.lobbyId ?? null,
    title: "Workshop Opponent Invitation",
    role: "OPPONENT",
    requiresAuth: false,
    expiresAt,
    auth: {
      userSub: params.hostSub,
      accessToken: params.hostAccessToken,
      isGuest: false,
    },
  });

  const payload: MatchInvitePayload = {
    inviteId: record.id,
    kind: params.kind,
    ticket: params.ticket,
    hostSub: params.hostSub,
    matchTarget,
    expiresAt,
  };
  fallbackMatchInvites.set(record.id, payload);
  if (getServerConfig().redis.enabled) {
    const redis = getOptionalRedisClient();
    if (redis) {
      await redis
        .set(
          matchInviteRedisKey(record.id),
          JSON.stringify(payload),
          "EX",
          MATCH_INVITE_TTL_SECONDS
        )
        .catch(() => undefined);
    }
  }
  return record.id;
}

async function readOpenFgaMatchInvite(inviteId: unknown): Promise<MatchInvitePayload | null> {
  if (typeof inviteId !== "string" || !UUID_RE.test(inviteId.trim())) {
    return null;
  }
  const cleanId = inviteId.trim();
  let payload: MatchInvitePayload | null = null;
  if (getServerConfig().redis.enabled) {
    const redis = getOptionalRedisClient();
    if (redis) {
      const raw = await redis.get(matchInviteRedisKey(cleanId)).catch(() => null);
      if (raw) payload = JSON.parse(raw) as MatchInvitePayload;
    }
  }
  if (!payload) {
    payload = fallbackMatchInvites.get(cleanId) ?? null;
  }
  if (!payload || Date.parse(payload.expiresAt) <= Date.now()) {
    fallbackMatchInvites.delete(cleanId);
    return null;
  }

  const fga = getAuthoringOpenFgaClient();
  const redeemableByGuest = await fga.check(
    {
      user: "guest:*",
      relation: "can_redeem_guest",
      object: fgaInvite(cleanId),
    },
    { context: { current_time: new Date().toISOString() } }
  );
  if (!redeemableByGuest) return null;
  return payload;
}

export default async function authoringSharePlayHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const session = await getSessionDirect(req).catch(() => null);
  let userSub = session?.token?.sub ?? "";
  let accessToken = session?.token?.error
    ? ""
    : ((session?.token?.accessToken as string | undefined) ?? "");
  let isGuest = Boolean(session?.token?.isGuest);

  let gqlClient = new AuthoringGraphQLDataClient(
    { userSub, accessToken },
    { allowAnonymous: true }
  );

  if (req.method === "POST") exposeMatchTrace(res);
  try {
    if (req.method === "GET") {
      const projectId = Array.isArray(req.query.projectId)
        ? req.query.projectId[0]
        : req.query.projectId;
      const cardKey = Array.isArray(req.query.cardKey)
        ? req.query.cardKey[0]
        : req.query.cardKey;
      if (!projectId) {
        res.status(400).json({ error: "projectId is required" });
        return;
      }
      const preview = await gqlClient.getSharedCardPreview({ projectId, cardKey });
      if (!preview) {
        res.status(403).json({ error: "Shared card not found or project is private" });
        return;
      }
      res.status(200).json({ preview });
      return;
    }

    if (req.method === "POST") {
      const body = (typeof req.body === "string" ? JSON.parse(req.body) : req.body) as {
        resumeToken?: string;
        opponent?: boolean;
        opponentDecks?: unknown;
        lobbyId?: string;
        deckId?: string;
        inspect?: boolean;
        previousResumeToken?: string;
        operation?:
          | "invitation_link"
          | "host_decks"
          | "opponent_ready"
          | "invite_opponent"
          | "join_opponent"
          | "resume_match"
          | "start_shared_match"
          | "play_action"
          | "play_snapshot";
        token?: string;
        projectId?: string | null;
        cardKey?: string;
        sessionId?: string;
        playerSecret?: string;
        actionIndex?: number;
        webgl?: boolean;
      };

      const op = body.operation ?? "start_shared_match";

      if (
        op === "invitation_link" ||
        op === "invite_opponent" ||
        op === "join_opponent" ||
        op === "host_decks" ||
        op === "opponent_ready"
      ) {
        res.setHeader("Cache-Control", "private, no-store");
        if (op !== "join_opponent") {
          const host = await requireAuthoringApiAuth(req, res, { rejectGuest: true });
          if (!host) return;
          gqlClient = new AuthoringGraphQLDataClient(host);
          const prepared = body.projectId && preparedSession(body.projectId);
          if (op === "invitation_link" || (op === "opponent_ready" && prepared)) {
            if (!body.lobbyId || !prepared || !host.userSub) return res.status(400).end();
            const ready = !!(await selectedDeck(body.lobbyId, host.userSub, prepared));
            if (op === "opponent_ready") return res.status(200).json({ ready });
            const inviteId = await createOpenFgaMatchInvite({
              hostSub: host.userSub,
              hostAccessToken: host.accessToken,
              projectId: body.projectId,
              kind: "workshop-choice",
              ticket: body.lobbyId,
              lobbyId: body.lobbyId,
            });
            return res.status(200).json({ token: inviteId, ready });
          }
          const receipt = await readMatchReceipt(host.accessToken, body.resumeToken);
          if (!receipt?.sessionId || !host.userSub) {
            res.status(403).json({ error: "Open your playtest before inviting an opponent." });
            return;
          }
          if (op === "host_decks") {
            const decks = await playableDecks(gqlClient);
            return res.status(200).json({ decks: decks.map(({ id, name }) => ({ id, name })) });
          }
          if (op === "opponent_ready") {
            if (!body.lobbyId) return res.status(400).end();
            return res
              .status(200)
              .json({ ready: !!(await selectedDeck(body.lobbyId, host.userSub, receipt.sessionId)) });
          }
          if (body.opponentDecks) {
            const lobbyId = await offerDecks(
              gqlClient,
              host.userSub,
              receipt.sessionId,
              body.opponentDecks
            );
            const inviteId = await createOpenFgaMatchInvite({
              hostSub: host.userSub,
              hostAccessToken: host.accessToken,
              projectId: body.projectId,
              kind: "workshop-choice",
              ticket: lobbyId,
              matchSessionId: receipt.sessionId,
              lobbyId,
            });
            return res.status(200).json({ token: inviteId, lobbyId });
          }
          const previous = await readMatchReceipt(host.accessToken, body.previousResumeToken);
          const origin = previous?.sessionId || prepared;
          if (
            body.lobbyId &&
            (receipt.opponentLobby !== body.lobbyId ||
              !origin ||
              origin === receipt.sessionId ||
              !(await selectedDeck(body.lobbyId, host.userSub, origin)))
          ) {
            return res.status(403).end();
          }
          if (body.lobbyId) {
            const published = await publishedSeat(body.lobbyId);
            if (published) {
              return published === receipt.sessionId
                ? res.status(200).json({ ready: true })
                : res.status(409).end();
            }
            const { isInMatch } = await gqlClient.executeGraphQL<{ isInMatch?: string }>(
              "query {isInMatch}"
            );
            if (String(isInMatch) !== receipt.serverGameId) {
              return res.status(202).json({ ready: false });
            }
          }
          const result = await gqlClient.executeGraphQL<{ inviteAuthoringOpponent: string }>(
            "mutation InviteOpponent($id: String!) { inviteAuthoringOpponent(sessionId: $id) }",
            { id: receipt.sessionId }
          );
          if (body.lobbyId && origin) {
            await publishSeat(
              body.lobbyId,
              host.userSub,
              origin,
              receipt.sessionId,
              result.inviteAuthoringOpponent
            );
            return res.status(200).json({ ready: true });
          }
          const inviteId = await createOpenFgaMatchInvite({
            hostSub: host.userSub,
            hostAccessToken: host.accessToken,
            projectId: body.projectId,
            kind: "workshop-opponent",
            ticket: result.inviteAuthoringOpponent,
            matchSessionId: receipt.sessionId,
          });
          res.status(200).json({ token: inviteId });
          return;
        }

        const invite = await readOpenFgaMatchInvite(body.token);
        if (!invite) {
          res
            .status(410)
            .json({ error: "This invitation has expired. Ask the host for a new link." });
          return;
        }
        if (body.inspect && invite.kind === "workshop-opponent") {
          return res.status(200).json({ mode: "assigned" });
        }
        if (!accessToken) {
          const guestSession = await ensureKeycloakGuestNextAuthSession(req, res, gqlClient, {
            allowCreate: true,
            decks: true,
          });
          if (!guestSession) {
            res.status(401).json({ error: "Could not initialize opponent session." });
            return;
          }
          userSub = guestSession.userSub;
          accessToken = guestSession.accessToken;
          isGuest = guestSession.isGuest;
          gqlClient = new AuthoringGraphQLDataClient(
            { userSub, accessToken },
            { allowAnonymous: true }
          );
        } else if (!userSub) {
          const claims = decodeJwtClaimsUnverified(accessToken);
          userSub = claims.sub ?? "";
          isGuest = isGuest || isGuestUsername(claims.preferredUsername);
        }

        const fga = getAuthoringOpenFgaClient();
        const principal = fgaPrincipal(userSub, isGuest);
        const canRedeem = await fga.check(
          {
            user: principal,
            relation: isGuest ? "can_redeem_guest" : "can_redeem_user",
            object: fgaInvite(invite.inviteId),
          },
          { context: { current_time: new Date().toISOString() } }
        );
        if (!canRedeem) {
          res.status(410).json({ error: "This invitation has expired. Ask the host for a new link." });
          return;
        }
        await fga.writeTuples([
          {
            user: principal,
            relation: "redeemed_viewer",
            object: fgaInvite(invite.inviteId),
          },
        ]);
        const canControlOpponentSeat = await fga.check({
          user: principal,
          relation: "can_control_seat1",
          object: fgaMatchSession(invite.matchTarget),
        });
        if (!canControlOpponentSeat) {
          res.status(403).json({ error: "You do not have access to this opponent seat." });
          return;
        }

        let ticket = invite.ticket;
        if (invite.kind === "workshop-choice") {
          const result = await selectDeck(
            gqlClient,
            ticket,
            userSub,
            body.inspect ? undefined : body.deckId
          );
          if (!result) return res.status(409).json({ error: "This seat or deck is unavailable." });
          if (result.choices) return res.status(200).json(result);
          if (body.inspect || !result.ticket) return res.status(202).json({ waiting: true });
          ticket = result.ticket;
        }
        const { joinAuthoringOpponent: match } = await gqlClient.executeGraphQL<{
          joinAuthoringOpponent: {
            sessionId: string;
            gameId: string;
            playerKey: string;
            playerSecret: string;
          };
        }>(
          "mutation JoinOpponent($ticket: String!) { joinAuthoringOpponent(ticket: $ticket) { sessionId gameId playerKey playerSecret } }",
          { ticket }
        );
        res
          .status(200)
          .json({ match, ...(await matchCredentials(accessToken, match, undefined, { isOpponent: true })) });
        return;
      }

      if (op === "resume_match") {
        if (!accessToken) {
          const existing = await ensureKeycloakGuestNextAuthSession(req, res, gqlClient, {
            allowCreate: false,
            decks: body.opponent === true,
          });
          if (existing) {
            userSub = existing.userSub;
            accessToken = existing.accessToken;
            isGuest = existing.isGuest;
            gqlClient = new AuthoringGraphQLDataClient(
              { userSub, accessToken },
              { allowAnonymous: true }
            );
          }
        }
        await resumeMatch(gqlClient, accessToken, body.resumeToken, res);
        return;
      }

      const wantsWebGL =
        body.webgl === true &&
        ((op === "play_snapshot" && body.token) ||
          (op === "start_shared_match" && body.cardKey));
      if (wantsWebGL && !accessToken) {
        const guestSession = await ensureKeycloakGuestNextAuthSession(req, res, gqlClient, {
          allowCreate: true,
          decks: false,
        });
        if (guestSession) {
          userSub = guestSession.userSub;
          accessToken = guestSession.accessToken;
          isGuest = guestSession.isGuest;
          gqlClient = new AuthoringGraphQLDataClient(
            { userSub, accessToken },
            { allowAnonymous: true }
          );
        }
      }
      res.setHeader("Cache-Control", "private, no-store");

      if (op === "play_snapshot") {
        if (!body.token) {
          res.status(400).json({ error: "Play link required" });
          return;
        }
        if (UUID_RE.test(body.token) && userSub) {
          const sharing = getAuthoringSharingService();
          const resolved = await sharing
            .resolveShareLinkAsync(body.token, { userSub, accessToken, isGuest })
            .catch(() => null);
          if (resolved) {
            await sharing
              .acceptShareLink({
                userSub,
                isGuest,
                inviteId: resolved.id,
                auth: { userSub, accessToken, isGuest },
              })
              .catch(() => undefined);
          }
        }
        const match = await gqlClient.startSharedSnapshotMatch(body.token);
        if (wantsWebGL) {
          await retirePreviousMatch(gqlClient, accessToken, body.previousResumeToken, match.sessionId);
        }
        res.setHeader("Cache-Control", "private, no-store");
        res
          .status(200)
          .json({ match, ...(wantsWebGL ? await matchCredentials(accessToken, match) : {}) });
        return;
      }

      if (op === "start_shared_match") {
        if (!body.cardKey) {
          res.status(400).json({ error: "cardKey is required" });
          return;
        }
        try {
          const match = await gqlClient.startSharedAuthoringMatch({
            projectId: body.projectId ?? null,
            cardKey: body.cardKey,
          });
          if (wantsWebGL) {
            await retirePreviousMatch(gqlClient, accessToken, body.previousResumeToken, match.sessionId);
          }
          res
            .status(200)
            .json({ match, ...(wantsWebGL ? await matchCredentials(accessToken, match) : {}) });
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/private|not found|unauthorized|42501/i.test(msg)) {
            res.status(403).json({ error: "You don’t have access to this project or match." });
            return;
          }
          throw err;
        }
      }

      if (op === "play_action") {
        if (!body.sessionId || !body.playerSecret || typeof body.actionIndex !== "number") {
          res.status(400).json({
            error: "sessionId, playerSecret, and numeric actionIndex are required",
          });
          return;
        }
        try {
          const match = await gqlClient.playAuthoringMatchAction({
            sessionId: body.sessionId,
            playerSecret: body.playerSecret,
            actionIndex: body.actionIndex,
          });
          res
            .status(200)
            .json({ match, ...(wantsWebGL ? await matchCredentials(accessToken, match) : {}) });
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/not authorized|not found/i.test(msg)) {
            res.status(403).json({ error: "You don’t have access to this project or match." });
            return;
          }
          throw err;
        }
      }
    }

    res.status(405).json({ error: "Method not allowed" });
  } catch (err: unknown) {
    recordFailure(err);
    if (/Invitation expired/.test(String(err))) {
      return res.status(410).json({ error: "This invitation has expired." });
    }
    if (
      /Invitation unavailable|cannot accept another player|Finish the current playtest/.test(
        String(err)
      )
    ) {
      return res.status(409).json({
        error: "This seat is unavailable. Check the current match or ask the host for a new link.",
      });
    }
    res.status(500).json({
      error: /startAuthoringMatch|authoringMatchState/.test(String(err))
        ? sanitizeWorkshopErrorText(err, "match")
        : "The game could not start. Please try again.",
    });
  }
}
