import { pipeUIMessageStreamToResponse } from "ai";
import type { NextApiRequest, NextApiResponse } from "next";
import { chunkStream, followRun, stopActiveRun } from "../../../server/authoring/chat-runs";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { requireAuthoringApiAuth } from "../../../server/authoring/request-auth";

/** GET attaches to a running response. DELETE stops it for every connected browser. */
export default async function chatStreamHandler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["GET", "DELETE"] });
  if (!auth) return;
  const { threadId, messageId } = req.query;
  if (typeof threadId !== "string" || (req.method === "GET" && typeof messageId !== "string")) {
    res.status(400).json({ error: "Choose a conversation and response." });
    return;
  }
  const gqlClient = new AuthoringGraphQLDataClient({ userSub: auth.userSub, accessToken: auth.accessToken });

  if (req.method === "DELETE") {
    if (auth.isGuest) {
      res.status(403).json({ error: "Guest viewers cannot stop runs." });
      return;
    }
    const { getAuthoringSharingService } = await import("../../../server/authoring/sharing-service");
    const sharing = getAuthoringSharingService();
    const fgaAccess = await sharing.getConversationAccess(auth.userSub, threadId, auth);
    const stopped = await stopActiveRun(threadId, async active => {
      if (fgaAccess.canManageSharing) return true;
      const row = (await gqlClient.getThreadMessages(threadId)).find(message => message.id === active);
      return row?.authorSub === auth.userSub;
    });
    res.status(stopped ? 202 : 404).end();
    return;
  }

  if (!(await gqlClient.canReadThread(threadId))) {
    res.status(404).end();
    return;
  }

  const closed = new AbortController();
  res.on("close", () => closed.abort());
  const chunks = await followRun(gqlClient, threadId, messageId as string, closed.signal);
  if (!chunks) {
    res.status(204).end();
    return;
  }
  pipeUIMessageStreamToResponse({
    response: res,
    headers: { "x-resumable-stream-id": messageId as string },
    stream: chunkStream(chunks),
    keepAliveMs: 15_000,
  });
}

export const config = { api: { responseLimit: false } };
