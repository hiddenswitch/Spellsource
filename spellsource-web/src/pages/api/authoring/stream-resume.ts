import type { NextApiRequest, NextApiResponse } from "next";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { requireAuthoringApiAuth } from "../../../server/authoring/request-auth";
import { AuthoringStreamReplayBuffer } from "../../../server/authoring/stream-buffer";

export default async function streamResumeHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["GET"] });
  if (!auth) return;
  const { userSub, accessToken } = auth;

  const threadId = Array.isArray(req.query.threadId)
    ? req.query.threadId[0]
    : req.query.threadId;
  const afterSeqRaw = Array.isArray(req.query.afterSeq)
    ? req.query.afterSeq[0]
    : req.query.afterSeq;

  if (!threadId) {
    res.status(400).json({ error: "threadId query parameter is required" });
    return;
  }

  const afterSeq = Math.max(0, Number(afterSeqRaw ?? 0) || 0);
  const gqlClient = new AuthoringGraphQLDataClient({ userSub, accessToken });

  const resumed = await AuthoringStreamReplayBuffer.resumeAfterSeq({
    threadId,
    afterSeq,
    gqlClient,
  });

  if (!resumed) {
    res.status(404).json({ error: "Thread not found" });
    return;
  }
  const messages = await gqlClient.getThreadMessages(threadId);

  res.status(200).json({
    ...resumed,
    messages,
  });
}
