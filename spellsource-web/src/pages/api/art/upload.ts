import { NextApiRequest, NextApiResponse } from "next";
import { getSessionDirect } from "../auth/[...nextauth]";
import { randomUUID } from "crypto";
import getRawBody from "raw-body";
import sharp from "sharp";
import { putS3Object, storeContentAddressedArt } from "../../../lib/s3-storage";

export const config = {
  api: {
    bodyParser: false, // pass raw buffer to S3 / SeaweedFS
  },
};

export default async function uploadArtHandler(req: NextApiRequest, res: NextApiResponse) {
  const session = await getSessionDirect(req);
  const userId = session?.token?.sub;

  if (!userId) {
    res.status(401).json("Must be logged in");
    return;
  }

  const uuid = randomUUID();

  try {
    if (req.query.reference === "1") {
      const input = await getRawBody(req, { limit: "16mb" });
      const decoder = sharp(input, { limitInputPixels: 16_777_216 });
      const { format } = await decoder.metadata();
      if (format !== "png" && format !== "jpeg") {
        res.status(400).json({ error: "Choose a PNG or JPEG reference image" });
        return;
      }
      const png = await decoder.rotate().png().toBuffer();
      const { sha256 } = await storeContentAddressedArt(png);
      res.status(200).json({ sha256 });
      return;
    }
    const rawBuffer = await getRawBody(req);
    await putS3Object({
      key: `images/uploaded/${userId}/${uuid}`,
      body: rawBuffer,
      contentType: req.headers["content-type"] || "application/octet-stream",
    });

    res.status(200).json(uuid);
  } catch (e: unknown) {
    const status = (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode || 500;
    res.status(status).json({ error: e instanceof Error ? e.message : String(e) });
  }
}
