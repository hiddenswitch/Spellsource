import {recordFailure, exposeMatchTrace} from "../../../server/telemetry/tracing";
import {sanitizeWorkshopErrorText} from "../../../lib/authoring-error-display";
import { matchCredentials, resumeMatch, retirePreviousMatch } from "../../../server/authoring/match-receipt";
import type { NextApiRequest, NextApiResponse } from "next";
import { decode, encode } from "next-auth/jwt";
import { getSessionDirect } from "../auth/[...nextauth]";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { getServerConfig } from "../../../server/config";

// Reuse a guest seat across explicit plays, including reloads. The browser
// sends the encrypted cookie only to this endpoint.
async function guestSeat(req: NextApiRequest, res: NextApiResponse, client: AuthoringGraphQLDataClient, allowCreate = true) {
  const cfg = getServerConfig();
  const secret = cfg.auth.sessionSecret;
  const cookie = "spellsource-play-guest";
  if (secret && req.cookies[cookie]) {
    const saved = await decode({ token: req.cookies[cookie], secret }).catch(() => null);
    if (saved && typeof saved.accessToken === "string" && Number(saved.accessTokenExpires) > Date.now() + 30_000) {
      return saved.accessToken;
    }
  }
  if (!allowCreate) return "";
  const data = await client.executeGraphQL<{ createAccount: { accessToken: { token: string } } }>(
    `mutation CreatePlayGuest {
      createAccount(input: {guest: true, decks: false, email: "", username: "", password: ""}) {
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
        previousResumeToken?: string;
        operation?: "resume_match" | "start_shared_match" | "play_action" | "play_snapshot";
        token?: string;
        projectId?: string | null;
        cardKey?: string;
        sessionId?: string;
        playerSecret?: string;
        actionIndex?: number;
        webgl?: boolean;
      };

      const op = body.operation ?? "start_shared_match";

      if (op === "resume_match") {
        if (!accessToken) {
          accessToken = await guestSeat(req, res, gqlClient, false);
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
    res.status(500).json({ error: /startAuthoringMatch|authoringMatchState/.test(String(err)) ? sanitizeWorkshopErrorText(err, "match") : "The game could not start. Please try again." });
  }
}
