import type { NextApiRequest, NextApiResponse } from "next";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { requireAuthoringApiAuth } from "../../../server/authoring/request-auth";
import getRawBody from "raw-body";
import { createHash } from "node:crypto";

export const config = { api: { bodyParser: false, responseLimit: false } };
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export default async function layeredArt(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["GET", "POST"] });
  if (!auth) return;
  const { project, asset, card, copy } = req.query;
  if (typeof project !== "string" || !uuid.test(project) || typeof asset !== "string"
    || !/^[a-f\d]{64}$/.test(asset) || (card !== undefined && typeof card !== "string")) {
    return res.status(400).json({ error: "Invalid artwork reference" });
  }
  const client = new AuthoringGraphQLDataClient(auth);
  const params = { targetProject: project, assetKey: asset, convertedCopy: copy === "1" };
  try {
    if (req.method === "GET") {
      const { readLayeredArt } = await client.executeGraphQL<{readLayeredArt: string | null}>(
        `query ProjectArtwork($targetProject: UUID!, $assetKey: String!, $convertedCopy: Boolean!) {
          readLayeredArt(targetProject: $targetProject, assetKey: $assetKey, convertedCopy: $convertedCopy)
        }`, params);
      let source = readLayeredArt;
      if (!source && !params.convertedCopy && typeof card === "string" &&
          createHash("sha256").update("card:" + card).digest("hex") === asset) {
        source = (await client.getProject(project))?.headRevision?.cardsMap?.[card]?.asepriteBase64 ?? null;
      }
      if (!source) return res.status(204).end();
      res.setHeader("Content-Type", "application/octet-stream");
      return res.send(Buffer.from(source, "base64"));
    }
    const id = req.headers["idempotency-key"];
    if (typeof id !== "string" || !uuid.test(id)) return res.status(400).json({ error: "Invalid save identifier" });
    const file = await getRawBody(req, {limit: "8mb"});
    if (file.length < 128 || file.readUInt16LE(4) !== 0xa5e0 || file.readUInt32LE(0) !== file.length)
      return res.status(400).json({ error: "Invalid Aseprite document" });
    const { saveLayeredArt } = await client.executeGraphQL<{ saveLayeredArt: {json: {revision: number}} }>(
      `mutation SaveArtwork($input: SaveLayeredArtInput!) { saveLayeredArt(input: $input) { json } }`,
      { input: { ...params, requestId: id, fileBase64: file.toString("base64"), targetCard: card || null } });
    return res.json(saveLayeredArt.json);
  } catch (error) {
    if ((error as {status?: number}).status === 413) return res.status(413).json({error: "Artwork exceeds 8 MiB"});
    const message = error instanceof Error ? error.message : "";
    if (/no rows|permission|not authorized|access denied|row.level security/i.test(message))
      return res.status(403).json({error: "This project is unavailable for editing"});
    console.error("Layered artwork operation failed", (error as {name?: string}).name);
    return res.status(502).json({error: "The project artwork service could not complete the request"});
  }
}
