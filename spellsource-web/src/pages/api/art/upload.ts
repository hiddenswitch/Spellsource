import { NextApiRequest, NextApiResponse } from "next";
import { getSessionDirect } from "../auth/[...nextauth]";
import { randomUUID } from "crypto";
import getRawBody from "raw-body";
import sharp from "sharp";
import { storePrivateArt } from "../../../server/authoring/art-proposals";
import { putS3Object } from "../../../lib/s3-storage";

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

  if (req.method !== "POST") return res.status(405).end();
  const uuid = randomUUID();

  try {
    const input = await getRawBody(req, { limit: "16mb" });
    const decoder = sharp(input, { limitInputPixels: 16_777_216 });
    const { format } = await decoder.metadata();
    if (format !== "png" && format !== "jpeg") {
      return res.status(400).json({ error: "Choose a PNG or JPEG reference image" });
    }
    const png = await decoder.rotate().png().toBuffer();
    if (req.query.reference === "1") {
      const owner = {userSub: userId, accessToken: session.token?.accessToken as string | undefined};
      return res.json(await storePrivateArt(owner, png, "reference.png"));
    }
    await putS3Object({key: `images/uploaded/${userId}/${uuid}`, body: png, contentType: "image/png"});
    return res.status(200).json(uuid);
  } catch (e: unknown) {
    const status = (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode || 500;
    res.status(status).json({ error: e instanceof Error ? e.message : String(e) });
  }
}
