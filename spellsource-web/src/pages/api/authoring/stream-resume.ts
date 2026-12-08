import type { NextApiRequest, NextApiResponse } from "next";
import { getSessionDirect } from "../auth/[...nextauth]";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { AuthoringStreamReplayBuffer } from "../../../server/authoring/stream-buffer";

export default async function streamResumeHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const session = await getSessionDirect(req);
  const userSub = session?.token?.sub;
  const accessToken = (session?.token?.accessToken as string | undefined) ?? "";

  if (!userSub) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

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

  const messages = await gqlClient.getThreadMessages(threadId).catch(() => []);

  res.status(200).json({
    ...resumed,
    messages,
  });
}
