import type { NextApiRequest, NextApiResponse } from "next";
import type { CardsMap, TestsMap } from "../../../lib/authoring-types";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../../../server/authoring/k8s-sandbox-client";
import { getAuthoringQuotaManager } from "../../../server/authoring/quotas";
import {
  parseNextApiJsonBody,
  requireAuthoringApiAuth,
} from "../../../server/authoring/request-auth";

export default async function sandboxTestHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["POST"] });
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
  if (
    !project &&
    (process.env.KUBERNETES_SERVICE_HOST || process.env.AUTHORING_REQUIRE_GRAPHQL === "true")
  ) {
    res.status(404).json({ error: "Project not found" });
    return;
  }

  const sandboxClient = new KubernetesAuthoringSandboxClient({
    userSub,
    projectId: body.projectId,
  });

  const report = await sandboxClient.validateAndTestCards({
    cardsMap: body.cardsMap ?? project?.headRevision?.cardsMap ?? {},
    testsMap: body.testsMap ?? project?.headRevision?.testsMap ?? {},
    fuzzGames: body.fuzzGames ?? 5,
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
