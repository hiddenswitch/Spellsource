import { NextApiRequest, NextApiResponse } from "next";
import { getS3Object, readContentAddressedArt } from "../../../../lib/s3-storage";

export default async function generatedArtByHashHandler(req: NextApiRequest, res: NextApiResponse) {
  const hash = Array.isArray(req.query["hash"]) ? req.query["hash"][0] : req.query["hash"];
  if (!hash) {
    res.status(400).json({ error: "Missing art hash" });
    return;
  }

  const normalizedHash = hash.replace(/\.png$/i, "");

  if (/^[0-9a-f]{64}$/i.test(normalizedHash)) {
    const resolved = await readContentAddressedArt(normalizedHash, { includeLegacyKey: true });
    if (resolved?.status === "ok") {
      res
        .status(200)
        .setHeader("Content-Type", resolved.contentType || "image/png")
        .setHeader("Cache-Control", "public, max-age=31536000, immutable")
        .send(resolved.body);
      return;
    }
  }

  try {
    const data = await getS3Object({ key: `images/generated/${normalizedHash}` });
    res
      .status(200)
      .setHeader("Content-Type", data.contentType || "image/png")
      .setHeader("Cache-Control", "public, max-age=31536000, immutable")
      .send(data.body);
  } catch (e: unknown) {
    const status = (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode || 500;
    res.status(status).json({ error: e instanceof Error ? e.message : String(e) });
  }
}
