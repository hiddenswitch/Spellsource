import { pipeUIMessageStreamToResponse, type UIMessage } from "ai";
import type { NextApiRequest, NextApiResponse } from "next";
import { AuthoringChatLaunchError, launchAuthoringChatTurn } from "../../../server/authoring/chat-launcher";
import { ChatRunActiveError, chunkStream } from "../../../server/authoring/chat-runs";
import { getAuthoringModelRegistry } from "../../../server/authoring/model-registry";
import { AuthoringQuotaExceededError } from "../../../server/authoring/quotas";
import { parseNextApiJsonBody, requireAuthoringApiAuth } from "../../../server/authoring/request-auth";
import { UserFilesError } from "../../../server/authoring/user-files";
import { getSpellsourceMastra } from "../../../server/mastra";
import { recordFailure } from "../../../server/telemetry/tracing";

export default async function authoringChatHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method === "GET") {
    const registry = getAuthoringModelRegistry();
    const { workspace } = await getSpellsourceMastra();
    const skills = await workspace.skills?.list();
    res.status(200).json({
      engine: "mastra",
      models: registry.listPublicModels(),
      skills: (skills ?? []).map((s) => ({
        name: s.name,
        description: s.description,
      })),
    });
    return;
  }

  const auth = await requireAuthoringApiAuth(req, res, {
    allowedMethods: ["POST"],
    rejectGuest: true,
  });
  if (!auth) return;

  const body = parseNextApiJsonBody<{
    projectId?: string;
    threadId?: string;
    dimetricView?: boolean;
    messages?: UIMessage[];
  }>(req);

  try {
    const launched = await launchAuthoringChatTurn({
      auth,
      projectId: body.projectId ?? "",
      threadId: body.threadId,
      dimetricView: body.dimetricView,
      messages: Array.isArray(body.messages) ? body.messages : [],
    });

    res.setHeader("X-Spellsource-Agent-Engine", "mastra");
    res.setHeader("X-Spellsource-Thread-Id", launched.threadId);
    res.setHeader("X-Spellsource-Message-Id", launched.messageId);
    res.setHeader("X-Spellsource-Prompt-Cache-Key", launched.promptCacheKey);
    res.setHeader("X-Resumable-Stream-Id", launched.messageId);

    const closed = new AbortController();
    res.on("close", () => closed.abort());
    pipeUIMessageStreamToResponse({
      response: res,
      stream: chunkStream(launched.response.read(closed.signal)),
      keepAliveMs: 15_000,
    });
  } catch (error) {
    if (error instanceof AuthoringQuotaExceededError) {
      res.status(error.statusCode).json({ error: error.message, resourceKind: error.resourceKind });
      return;
    }
    if (error instanceof AuthoringChatLaunchError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    if (error instanceof UserFilesError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if (error instanceof ChatRunActiveError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    recordFailure(error);
    res.status(500).json({ error: "Could not send the message. Try again." });
  }
}

export const config = { api: { bodyParser: { sizeLimit: "14mb" }, responseLimit: false } };
