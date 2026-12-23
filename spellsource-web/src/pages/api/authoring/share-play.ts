import {preparedSession, offerDecks, playableDecks, publishedSeat, publishSeat, selectedDeck, selectDeck} from "../../../server/authoring/opponent-decks";
import {requireAuthoringApiAuth} from "../../../server/authoring/request-auth";
import {recordFailure, exposeMatchTrace} from "../../../server/telemetry/tracing";
import {sanitizeWorkshopErrorText} from "../../../lib/authoring-error-display";
import { readMatchReceipt, matchCredentials, resumeMatch, retirePreviousMatch } from "../../../server/authoring/match-receipt";
import type { NextApiRequest, NextApiResponse } from "next";
import { decode, encode } from "next-auth/jwt";
import { getSessionDirect } from "../auth/[...nextauth]";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { getServerConfig } from "../../../server/config";

// Reuse a guest seat across explicit plays, including reloads. The browser
// sends the encrypted cookie only to this endpoint.
async function guestSeat(req: NextApiRequest, res: NextApiResponse, client: AuthoringGraphQLDataClient, allowCreate = true, opponent = false) {
  const cfg = getServerConfig();
  const secret = cfg.auth.sessionSecret;
  const cookie = opponent ? "spellsource-invited-player" : "spellsource-play-guest";
  if (secret && req.cookies[cookie]) {
    const saved = await decode({ token: req.cookies[cookie], secret }).catch(() => null);
    if (saved && typeof saved.accessToken === "string" && Number(saved.accessTokenExpires) > Date.now() + 30_000) {
      return saved.accessToken;
    }
  }
  if (!allowCreate) return "";
  const data = await client.executeGraphQL<{ createAccount: { accessToken: { token: string } } }>(
    `mutation CreatePlayGuest {
      createAccount(input: {guest: true, decks: ${opponent ? "true" : "false"}, email: "", username: "", password: ""}) {
        accessToken { token }
      }
    }`, {}, true
  );
  const accessToken = data.createAccount.accessToken.token;
  if (secret) {
    const { exp } = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString());
    const maxAge = Math.max(1, Math.floor(exp - Date.now() / 1000));
    const encrypted = await encode({ secret, maxAge, token: { accessToken, accessTokenExpires: exp * 1000 } });
    res.setHeader("Set-Cookie", `${cookie}=${encrypted}; HttpOnly; SameSite=Lax; Path=/api/authoring/share-play; Max-Age=${maxAge}${cfg.isProduction ? "; Secure" : ""}`);
  }
  return accessToken;
}

export default async function authoringSharePlayHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const session = await getSessionDirect(req);
  const userSub = session?.token?.sub ?? "";
  let accessToken = (session?.token?.accessToken as string | undefined) ?? "";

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
        operation?: "invitation_link" | "host_decks" | "opponent_ready" | "invite_opponent" | "join_opponent" | "resume_match" | "start_shared_match" | "play_action" | "play_snapshot";
        token?: string;
        projectId?: string | null;
        cardKey?: string;
        sessionId?: string;
        playerSecret?: string;
        actionIndex?: number;
        webgl?: boolean;
      };

      const op = body.operation ?? "start_shared_match";

      if (op === "invitation_link" || op === "invite_opponent" || op === "join_opponent" || op === "host_decks" || op === "opponent_ready") {
        res.setHeader("Cache-Control", "private, no-store");
        const secret = getServerConfig().auth.sessionSecret;
        if (!secret) throw Error("Workshop invitations require the configured session secret.");
        if (op !== "join_opponent") {
          const host = await requireAuthoringApiAuth(req, res);
          if (!host) return;
          gqlClient = new AuthoringGraphQLDataClient(host);
          // The tool stores only an opaque lobby ID in conversation history. The
          // owner obtains the signed guest URL separately, outside model context.
          const prepared = body.projectId && preparedSession(body.projectId);
          if (op === "invitation_link" || (op === "opponent_ready" && prepared)) {
            if (!body.lobbyId || !prepared || !host.userSub) return res.status(400).end();
            const ready = !!await selectedDeck(body.lobbyId,host.userSub,prepared);
            if (op === "opponent_ready") return res.status(200).json({ready});
            const token = await encode({secret,maxAge:3600,token:{purpose:"workshop-choice",ticket:body.lobbyId}});
            return res.status(200).json({token,ready});
          }
          const receipt = await readMatchReceipt(host.accessToken, body.resumeToken);
          if (!receipt?.sessionId || !host.userSub) {
            res.status(403).json({error: "Open your playtest before inviting an opponent."});
            return;
          }
          if (op === "host_decks") {
            const decks = await playableDecks(gqlClient);
            return res.status(200).json({decks:decks.map(({id,name})=>({id,name}))});
          }
          if (op === "opponent_ready") {
            if (!body.lobbyId) return res.status(400).end();
            return res.status(200).json({ready:!!await selectedDeck(body.lobbyId, host.userSub, receipt.sessionId)});
          }
          if (body.opponentDecks) {
            const lobbyId = await offerDecks(gqlClient,host.userSub,receipt.sessionId,body.opponentDecks);
            const token = await encode({secret,maxAge:3600,token:{purpose:"workshop-choice",ticket:lobbyId}});
            return res.status(200).json({token,lobbyId});
          }
          const previous = await readMatchReceipt(host.accessToken,body.previousResumeToken);
          const origin = previous?.sessionId || prepared;
          if (body.lobbyId && (receipt.opponentLobby!==body.lobbyId || !origin || origin===receipt.sessionId ||
            !await selectedDeck(body.lobbyId,host.userSub,origin))) return res.status(403).end();
          if (body.lobbyId) {
            // A reconnect must not rotate the ticket or invite a second player.
            const published = await publishedSeat(body.lobbyId);
            if (published) return published === receipt.sessionId
              ? res.status(200).json({ready:true}) : res.status(409).end();
            // Wait for Unity to select the host seat before inviting the guest.
            const {isInMatch}=await gqlClient.executeGraphQL<{isInMatch?:string}>("query {isInMatch}");
            if (String(isInMatch)!==receipt.serverGameId) return res.status(202).json({ready:false});
          }
          const result = await gqlClient.executeGraphQL<{inviteAuthoringOpponent: string}>(
            "mutation InviteOpponent($id: String!) { inviteAuthoringOpponent(sessionId: $id) }", {id: receipt.sessionId});
          if (body.lobbyId && origin) {
            await publishSeat(body.lobbyId,host.userSub,origin,receipt.sessionId,result.inviteAuthoringOpponent);
            return res.status(200).json({ready:true});
          }
          const token = await encode({secret, maxAge: 3600, token: {
            purpose: "workshop-opponent", ticket: result.inviteAuthoringOpponent,
          }});
          res.status(200).json({token});
          return;
        }
        // Verify the invitation before allocating any anonymous transport.
        const invite = typeof body.token === "string" && body.token.length < 2048
          ? await decode({secret, token: body.token}).catch(() => null) : null;
        if (!invite || (invite.purpose !== "workshop-opponent" && invite.purpose !== "workshop-choice") || typeof invite.ticket !== "string") {
          res.status(410).json({error: "This invitation has expired. Ask the host for a new link."});
          return;
        }
        if (body.inspect && invite.purpose === "workshop-opponent") return res.status(200).json({mode:"assigned"});
        if (!accessToken) {
          accessToken = await guestSeat(req, res, gqlClient, true, true);
          gqlClient = new AuthoringGraphQLDataClient({userSub, accessToken}, {allowAnonymous: true});
        }
        let ticket = invite.ticket;
        if (invite.purpose === "workshop-choice") {
          const subject = JSON.parse(Buffer.from(accessToken.split(".")[1],"base64url").toString()).sub;
          const result = await selectDeck(gqlClient, ticket, subject, body.inspect ? undefined : body.deckId);
          if (!result) return res.status(409).json({error:"This seat or deck is unavailable."});
          if (result.choices) return res.status(200).json(result);
          if (body.inspect || !result.ticket) return res.status(202).json({waiting:true});
          ticket = result.ticket;
        }
        const {joinAuthoringOpponent: match} = await gqlClient.executeGraphQL<{
          joinAuthoringOpponent: {sessionId: string; gameId: string; playerKey: string; playerSecret: string}
        }>("mutation JoinOpponent($ticket: String!) { joinAuthoringOpponent(ticket: $ticket) { sessionId gameId playerKey playerSecret } }",
          {ticket});
        res.status(200).json({match, ...await matchCredentials(accessToken, match)});
        return;
      }

      if (op === "resume_match") {
        if (!accessToken) {
          accessToken = await guestSeat(req, res, gqlClient, false, body.opponent === true);
          gqlClient = new AuthoringGraphQLDataClient({ userSub, accessToken }, { allowAnonymous: true });
        }
        await resumeMatch(gqlClient, accessToken, body.resumeToken, res);
        return;
      }
      const wantsWebGL = body.webgl === true && (
        (op === "play_snapshot" && body.token) || (op === "start_shared_match" && body.cardKey)
      );
      if (wantsWebGL && !accessToken) {
        accessToken = await guestSeat(req, res, gqlClient);
        gqlClient = new AuthoringGraphQLDataClient({ userSub, accessToken }, { allowAnonymous: true });
      }
      res.setHeader("Cache-Control", "private, no-store");


      if (op === "play_snapshot") {
        if (!body.token) {
          res.status(400).json({ error: "Play link required" });
          return;
        }
        const match = await gqlClient.startSharedSnapshotMatch(body.token);
        if (wantsWebGL) await retirePreviousMatch(gqlClient, accessToken, body.previousResumeToken, match.sessionId);
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).json({ match, ...(wantsWebGL ? await matchCredentials(accessToken, match) : {}) });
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
          if (wantsWebGL) await retirePreviousMatch(gqlClient, accessToken, body.previousResumeToken, match.sessionId);
          res.status(200).json({ match, ...(wantsWebGL ? await matchCredentials(accessToken, match) : {}) });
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
          res.status(200).json({ match, ...(wantsWebGL ? await matchCredentials(accessToken, match) : {}) });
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
    if (/Invitation expired/.test(String(err))) return res.status(410).json({error:"This invitation has expired."});
    if (/Invitation unavailable|cannot accept another player|Finish the current playtest/.test(String(err))) {
      return res.status(409).json({error:"This seat is unavailable. Check the current match or ask the host for a new link."});
    }
    res.status(500).json({ error: /startAuthoringMatch|authoringMatchState/.test(String(err)) ? sanitizeWorkshopErrorText(err, "match") : "The game could not start. Please try again." });
  }
}
