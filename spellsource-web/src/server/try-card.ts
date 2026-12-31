import type { NextApiRequest } from "next";
import { z } from "zod";
import { displayCard } from "../lib/card-face/portrait";
import { getSessionDirect } from "../pages/api/auth/[...nextauth]";
import { AuthoringGraphQLDataClient } from "./authoring/graphql-data-client";
import { getPublicCatalogueCard } from "./public-catalogue-card";

// The page and the Unity image endpoint must resolve the same card. Never
// fall back to a public namesake or the first available card in a project.
export async function resolveTryCard(req: NextApiRequest, cardId: string, projectId: string | null) {
  if (projectId === null) return getPublicCatalogueCard(cardId);
  if (!z.string().uuid().safeParse(projectId).success) return;
  const session = await getSessionDirect(req);
  const client = new AuthoringGraphQLDataClient(
    {
      userSub: session?.token?.sub ?? "",
      accessToken: String(session?.token?.accessToken ?? ""),
    },
    { allowAnonymous: true }
  );
  const preview = await client.getSharedCardPreview({ projectId, cardKey: cardId });
  if (preview?.projectId !== projectId || preview.cardKey !== cardId) return;
  return displayCard(preview.cardDesc, preview.cardsMap?.[cardId]?.artHash);
}
