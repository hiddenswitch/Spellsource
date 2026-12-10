import { createHash } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { displayCard } from "../../../lib/card-face/portrait";
import { renderCardImage } from "../../../server/card-image";
import { getPublicCatalogueCard } from "../../../server/public-catalogue-card";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { getSessionDirect } from "../auth/[...nextauth]";

export default async function cardImage(req: NextApiRequest, res: NextApiResponse) {
  const cardId = typeof req.query.cardId === "string" ? req.query.cardId : null;
  if (!cardId) return res.status(400).end();
  const projectId = typeof req.query.projectId === "string" ? req.query.projectId : null;
  res.setHeader("Cache-Control", projectId ? "private, no-store" : "public, max-age=0, must-revalidate");
  let card;
  if (projectId) {
    const session = await getSessionDirect(req);
    const client = new AuthoringGraphQLDataClient(
      {
        userSub: session?.token?.sub ?? "",
        accessToken: String(session?.token?.accessToken ?? ""),
      },
      { allowAnonymous: true }
    );
    const preview = await client.getSharedCardPreview({ projectId, cardKey: cardId });
    if (!preview || preview.cardKey !== cardId) return res.status(404).end();
    card = displayCard(preview.cardDesc, preview.cardsMap?.[cardId]?.artHash);
  } else {
    card = await getPublicCatalogueCard(cardId);
  }
  if (!card) return res.status(404).end();
  let png: Buffer;
  try {
    png = await renderCardImage(card, undefined, req.query?.view === "portrait");
  } catch {
    return res.setHeader("Cache-Control", "no-store").setHeader("Retry-After", "2").status(503).end();
  }
  const etag = '"' + createHash("sha256").update(png).digest("hex") + '"';
  res.setHeader("ETag", etag);
  if (req.headers["if-none-match"] === etag) return res.status(304).end();
  return res.setHeader("Content-Type", "image/png").setHeader("Content-Length", png.byteLength).status(200).end(png);
}
