import type { NextApiRequest, NextApiResponse } from "next";
import { getSessionDirect } from "../auth/[...nextauth]";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";

export default async function authoringSharePlayHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const session = await getSessionDirect(req);
  const userSub = session?.token?.sub ?? "";
  const accessToken = (session?.token?.accessToken as string | undefined) ?? "";

  const gqlClient = new AuthoringGraphQLDataClient(
    { userSub, accessToken },
    { allowAnonymous: true }
  );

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
        operation?: "start_shared_match" | "play_action" | "play_snapshot";
        token?: string;
        projectId?: string | null;
        cardKey?: string;
        sessionId?: string;
        playerSecret?: string;
        actionIndex?: number;
      };

      const op = body.operation ?? "start_shared_match";

      if (op === "play_snapshot") {
        if (!body.token) {
          res.status(400).json({ error: "Play link required" });
          return;
        }
        const match = await gqlClient.startSharedSnapshotMatch(body.token);
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).json({ match });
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
          res.status(200).json({ match });
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/private|not found|unauthorized|42501/i.test(msg)) {
            res.status(403).json({ error: msg });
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
          res.status(200).json({ match });
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/not authorized|not found/i.test(msg)) {
            res.status(403).json({ error: msg });
            return;
          }
          throw err;
        }
      }
    }

    res.status(405).json({ error: "Method not allowed" });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
}
