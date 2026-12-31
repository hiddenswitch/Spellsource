import {recordFailure} from "../../../server/telemetry/tracing";
import type { NextApiRequest, NextApiResponse } from "next";
import getRawBody from "raw-body";
import { uploadLimit, uploadUrl } from "../../../lib/authoring-uploads";
import { requireAuthoringApiAuth } from "../../../server/authoring/request-auth";
import { userUploadStore, UserFilesError } from "../../../server/authoring/user-files";

export const config = {api: {bodyParser: false}};

const INLINE_SAFE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

function isInlineSafeRasterMediaType(mediaType: string): boolean {
  return INLINE_SAFE_IMAGE_TYPES.has(mediaType.split(";", 1)[0].trim().toLowerCase());
}

export default async function uploads(req: NextApiRequest, res: NextApiResponse) {
  const auth = await requireAuthoringApiAuth(req, res, {
    allowedMethods: ["GET", "POST"],
    rejectGuest: req.method === "POST",
  });
  if (!auth) return;
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  let store: ReturnType<typeof userUploadStore> | undefined;
  try {
    store = userUploadStore(auth.userSub, auth.accessToken);
    if (req.method === "POST") {
      const bytes = await getRawBody(req, {limit: uploadLimit});
      const uploaded = await store.put(typeof req.query.filename === "string" ? req.query.filename : "image", bytes);
      res.status(201).json({url: uploadUrl(auth.userSub, uploaded.name), mediaType: uploaded.mediaType});
      return;
    }
    if (typeof req.query.artifact === "string" && req.query.artifact.trim().length > 0) {
      const artifactPath = req.query.artifact.trim();
      const { bytes, mediaType } = await store.getArtifact(artifactPath);
      if (!isInlineSafeRasterMediaType(mediaType)) {
        const baseName = artifactPath.split("/").pop()?.replace(/[^a-zA-Z0-9._-]/g, "_") || "artifact";
        res.setHeader("Content-Disposition", `attachment; filename="${baseName}"`);
      }
      res.setHeader("Content-Type", mediaType);
      res.status(200).send(bytes);
      return;
    }
    if (typeof req.query.hash === "string" && /^[0-9a-f]{64}$/i.test(req.query.hash.trim())) {
      const { bytes, mediaType } = await store.getByHash(req.query.hash.trim());
      if (!isInlineSafeRasterMediaType(mediaType)) {
        res.setHeader("Content-Disposition", "attachment");
      }
      res.setHeader("Content-Type", mediaType);
      res.status(200).send(bytes);
      return;
    }
    if (req.query.owner !== auth.userSub || typeof req.query.name !== "string") throw new UserFilesError(404, "Attachment unavailable.");
    const {bytes, mediaType} = await store.get(req.query.name);
    if (!isInlineSafeRasterMediaType(mediaType)) res.setHeader("Content-Disposition", "attachment");
    res.setHeader("Content-Type", mediaType);
    res.status(200).send(bytes);
  } catch (err) {
    const e = err as {status?: number; $metadata?: {httpStatusCode?: number}};
    const status = err instanceof UserFilesError ? err.status : e.status === 413 ? 413 :
      [403,404].includes(e.$metadata?.httpStatusCode ?? 0) ? 404 : 503;
    if (status >= 500) recordFailure(err);
    res.status(status).json({error: err instanceof UserFilesError ? err.message : status === 413 ? "Choose a file under 8 MB." : "Attachment unavailable."});
  } finally { store?.close(); }
}
