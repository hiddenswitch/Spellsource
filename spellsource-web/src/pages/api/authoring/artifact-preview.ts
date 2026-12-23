import {recordFailure} from "../../../server/telemetry/tracing";
import type { NextApiRequest, NextApiResponse } from "next";
import { contentAddressedArtHash } from "../../../lib/assigned-card-art";
import { uploadedFile } from "../../../lib/authoring-uploads";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { requireAuthoringApiAuth } from "../../../server/authoring/request-auth";
import {
  readWorkshopArtifact,
  readWorkshopArtifactInputSchema,
} from "../../../server/authoring/workshop-artifact-tools";

export default async function preview(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["POST"] });
  if (!auth) return;
  const input = readWorkshopArtifactInputSchema.safeParse(req.body);
  if (!input.success) return res.status(400).end();
  try {
    const client = new AuthoringGraphQLDataClient(auth);
    const result = await readWorkshopArtifact(client, auth.userSub, input.data, true);
    if (!result) return res.status(404).end();
    const { artifact, detail } = result;
    const url = typeof detail.url === "string" ? detail.url : "";
    const hash = contentAddressedArtHash(url) || uploadedFile(url)?.name.slice(0, 64);
    if (hash) {
      const { authoringProjectById: project } = await client.executeGraphQL<{
        authoringProjectById?: {
          title: string;
          headRevisionId: string;
          head?: { cardsMap: import("../../../lib/authoring-types").CardsMap };
        };
      }>(
        `query ArtifactUsage($id:UUID!) {
        authoringProjectById(id:$id) { title headRevisionId head:authoringRevisionByHeadRevisionId { cardsMap } }
      }`,
        { id: artifact.projectId }
      );
      if (project?.head?.cardsMap) {
        detail.project = project.title;
        if (artifact.kind === "Artwork" && req.body.projectId === artifact.projectId) {
          detail.revision = project.headRevisionId;
          detail.cards = Object.entries(project.head.cardsMap).map(([key, entry]) => ({
            key,
            name: entry.cardDesc?.name || key,
          }));
        }
        detail.assigned = Object.entries(project.head.cardsMap).flatMap(([key, entry]) => {
          const named = entry.cardDesc?.art?.sprite?.named;
          return (named ? contentAddressedArtHash(named) : entry.artHash) === hash
            ? [{ key, name: entry.cardDesc?.name || key }]
            : [];
        });
      }
    }
    return res.json(detail);
  } catch (error) {
    recordFailure(error);
    return res.status(502).end();
  }
}
