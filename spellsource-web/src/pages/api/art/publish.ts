import type { NextApiRequest, NextApiResponse } from "next";
import sharp from "sharp";
import { getS3Object, storeContentAddressedArt } from "../../../lib/s3-storage";
import { uploadedFile } from "../../../lib/authoring-uploads";
import { privateArtBytes } from "../../../server/authoring/art-proposals";
import { requireAuthoringApiAuth } from "../../../server/authoring/request-auth";

// Blockly promotes the selected image only when the designer publishes the card.
export default async function publish(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") return res.status(405).end();
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") return res.status(415).end();
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["POST"] });
  if (!auth) return;
  const { userSub, accessToken } = auth;
  const url = req.body?.url;
  if (typeof url !== "string" || !url.startsWith("/api/")) return res.status(400).end();
  const legacy =
    /^\/api\/art\/uploaded\/([^/]+)\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.exec(url);
  if ((legacy?.[1] ?? uploadedFile(url)?.owner) !== userSub) return res.status(404).end();
  let bytes: Buffer | null | undefined;
  try {
    bytes = legacy
      ? (await getS3Object({ key: "images/uploaded/" + userSub + "/" + legacy[2] })).body
      : await privateArtBytes({ userSub, accessToken }, url);
  } catch {
    return res.status(404).end();
  }
  if (!bytes) return res.status(404).end();
  try {
    const png = await sharp(bytes, { limitInputPixels: 16_777_216 }).rotate().png().toBuffer();
    const { sha256, artUrl } = await storeContentAddressedArt(png);
    return res.json({ sha256, artUrl });
  } catch {
    return res.status(502).json({ error: "Could not publish the selected artwork." });
  }
}
