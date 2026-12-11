import type { NextApiRequest, NextApiResponse } from "next";
import { loadConversation } from "../../../server/authoring/chat-runs";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { requireAuthoringApiAuth } from "../../../server/authoring/request-auth";

/** Opens a saved conversation and names the response that is still running, if any. */
export default async function streamResumeHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["GET"] });
  if (!auth) return;
  const { threadId } = req.query;
  if (typeof threadId !== "string" || !threadId) {
    res.status(400).json({ error: "threadId query parameter is required" });
    return;
  }
  const gqlClient = new AuthoringGraphQLDataClient({ userSub: auth.userSub, accessToken: auth.accessToken });
  if (!(await gqlClient.canReadThread(threadId))) {
    res.status(404).json({ error: "Thread not found" });
    return;
  }
  const rows = await gqlClient.getThreadMessages(threadId);
  res.status(200).json({ threadId, ...(await loadConversation(gqlClient, threadId, rows)) });
}
