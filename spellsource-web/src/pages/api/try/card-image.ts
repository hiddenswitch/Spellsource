import { createHash } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { renderCardImage } from "../../../server/card-image";
import { resolveTryCard } from "../../../server/try-card";

export default async function cardImage(req: NextApiRequest, res: NextApiResponse) {
  const cardId = typeof req.query.cardId === "string" ? req.query.cardId : null;
  if (!cardId) return res.status(400).end();
  if (Array.isArray(req.query.projectId)) return res.status(400).end();
  const projectId = req.query.projectId ?? null;
  res.setHeader("Cache-Control", projectId !== null ? "private, no-store" : "public, max-age=0, must-revalidate");
  const card = await resolveTryCard(req, cardId, projectId);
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
