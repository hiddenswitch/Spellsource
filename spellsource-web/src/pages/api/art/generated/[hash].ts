import { NextApiRequest, NextApiResponse } from "next";
import { getS3Object, readContentAddressedArt } from "../../../../lib/s3-storage";

const ALLOWED_ART_MIME_TYPES = new Set([
  "image/png",
  "image/webp",
  "image/jpeg",
  "image/gif",
]);

function safeImageContentType(raw?: string | null): string {
  const normalized = (raw ?? "").split(";", 1)[0].trim().toLowerCase();
  return ALLOWED_ART_MIME_TYPES.has(normalized) ? normalized : "image/png";
}

export default async function generatedArtByHashHandler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const hash = Array.isArray(req.query["hash"]) ? req.query["hash"][0] : req.query["hash"];
  if (!hash || typeof hash !== "string") {
    res.status(400).json({ error: "Missing art hash" });
    return;
  }

  const normalizedHash = hash.replace(/\.png$/i, "");
  if (!/^[0-9a-f]{64}$/i.test(normalizedHash)) {
    res.status(400).json({ error: "Invalid art hash" });
    return;
  }

  res.setHeader("X-Content-Type-Options", "nosniff");

  const resolved = await readContentAddressedArt(normalizedHash, { includeLegacyKey: true });
  if (resolved?.status === "ok") {
    res
      .status(200)
      .setHeader("Content-Type", safeImageContentType(resolved.contentType))
      .setHeader("Cache-Control", "public, max-age=31536000, immutable")
      .send(resolved.body);
    return;
  }

  try {
    const data = await getS3Object({ key: `images/generated/${normalizedHash}` });
    res
      .status(200)
      .setHeader("Content-Type", safeImageContentType(data.contentType))
      .setHeader("Cache-Control", "public, max-age=31536000, immutable")
      .send(data.body);
  } catch (e: unknown) {
    const status = (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    res.status(status === 404 || status === 403 ? 404 : 502).json({ error: "Generated artwork unavailable" });
  }
}
