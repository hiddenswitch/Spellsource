import type { NextApiRequest, NextApiResponse } from "next";
import type { CardsMap, TestsMap } from "../../../lib/authoring-types";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../../server/authoring/k8s-sandbox-client";
import { getAuthoringQuotaManager } from "../../../server/authoring/quotas";
import {
  parseNextApiJsonBody,
  requireAuthoringApiAuth,
} from "../../../server/authoring/request-auth";
import { getServerConfig } from "../../../server/config";

export default async function sandboxTestHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const auth = await requireAuthoringApiAuth(req, res, {
    allowedMethods: ["POST"],
    rejectGuest: true,
  });
  if (!auth) return;
  const { userSub, accessToken } = auth;

  const body = parseNextApiJsonBody<{
    projectId?: string;
    cardsMap?: CardsMap;
    testsMap?: TestsMap;
    fuzzGames?: number;
  }>(req);

  if (!body.projectId) {
    res.status(400).json({ error: "projectId is required" });
    return;
  }

  const gqlClient = new AuthoringGraphQLDataClient({ userSub, accessToken });
  const project = await gqlClient.getProject(body.projectId);
  if (!project && getServerConfig().auth.requireGraphql) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  if (project && getServerConfig().auth.requireGraphql) {
    const preview = await gqlClient
      .getSharedCardPreview({ projectId: body.projectId })
      .catch(() => null);
    if (preview && !preview.canEditProject && project.ownerSub !== userSub) {
      res.status(403).json({ error: "Write access to project is required to run sandbox tests." });
      return;
    }
  }

  const rawFuzz = typeof body.fuzzGames === "number" && Number.isFinite(body.fuzzGames)
    ? Math.trunc(body.fuzzGames)
    : 5;
  const boundedFuzzGames = Math.max(0, Math.min(25, rawFuzz));

  const sandboxClient = new KubernetesAuthoringSandboxClient({
    userSub,
    projectId: body.projectId,
  });

  const report = await sandboxClient.validateAndTestCards({
    cardsMap: body.cardsMap ?? project?.headRevision?.cardsMap ?? {},
    testsMap: body.testsMap ?? project?.headRevision?.testsMap ?? {},
    fuzzGames: boundedFuzzGames,
  });

  await getAuthoringQuotaManager().recordUsage(gqlClient, {
    userSub,
    projectId: body.projectId,
    kind: "SANDBOX_EXEC",
    modelOrQueue: report.sandboxBackend,
    sandboxMs: report.durationMs,
  });

  res.status(200).json({ report });
}
