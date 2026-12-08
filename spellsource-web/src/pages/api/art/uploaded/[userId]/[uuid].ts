import { NextApiRequest, NextApiResponse } from "next";
import { getS3Object } from "../../../../../lib/s3-storage";

export default async function uploadedArtHandler(req: NextApiRequest, res: NextApiResponse) {
  const userId = Array.isArray(req.query["userId"]) ? req.query["userId"][0] : req.query["userId"];
  const uuid = Array.isArray(req.query["uuid"]) ? req.query["uuid"][0] : req.query["uuid"];

  if (!userId || !uuid) {
    res.status(400).json({ error: "Missing userId or uuid" });
    return;
  }

  try {
    const data = await getS3Object({ key: `images/uploaded/${userId}/${uuid}` });
    res
      .status(200)
      .setHeader("Content-Type", data.contentType || "image/png")
      .send(data.body);
  } catch (e: unknown) {
    const status = (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode || 500;
    res.status(status).json({ error: e instanceof Error ? e.message : String(e) });
  }
}
