import {recordFailure} from "../../../server/telemetry/tracing";
import { withoutPngText } from "../../../server/comfy-client";
import { decodePngDataUrlOrBase64, pngDimensions } from "../../../lib/png-dimensions";
import { createHash } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import * as s3Storage from "../../../lib/s3-storage";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import {
  parseNextApiJsonBody,
  requireAuthoringApiAuth,
} from "../../../server/authoring/request-auth";
import { getServerConfig } from "../../../server/config";

export const config = {
  api: {
    bodyParser: {
      sizeLimit: "6mb",
    },
  },
};

export default async function authoringArtUploadHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const auth = await requireAuthoringApiAuth(req, res, {
    allowedMethods: ["POST"],
    allowDevAnonymous: true,
  });
  if (!auth) return;
  const { userSub, accessToken } = auth;

  const body = parseNextApiJsonBody<{
    projectId?: string;
    cardKey?: string;
    pngBase64?: string;
    prompt?: string;
  }>(req);

  if (!body.pngBase64 || typeof body.pngBase64 !== "string") {
    res.status(400).json({ error: "pngBase64 is required" });
    return;
  }

  let pngBytes: Buffer;
  let dimensions: { width: number; height: number };
  try {
    pngBytes = withoutPngText(decodePngDataUrlOrBase64(body.pngBase64));
    dimensions = pngDimensions(pngBytes);
  } catch {
    res.status(400).json({ error: "Payload must be a valid PNG image" });
    return;
  }

  const sha256 = createHash("sha256").update(pngBytes).digest("hex").toLowerCase();
  const artUrl = `/art/${sha256}.png`;

  try {
    if (!body.projectId) return res.status(400).json({ error: "Project required" });
    if (pngBytes.length > 4 * 1024 * 1024) {
      return res.status(413).json({ error: "Uploaded PNG exceeds 4 MiB limit" });
    }
    const gqlClient = new AuthoringGraphQLDataClient({ userSub, accessToken });
    const preview = await gqlClient.getSharedCardPreview({
      projectId: body.projectId,
      cardKey: body.cardKey,
    });
    if (!preview?.canEditProject || (body.cardKey && preview.cardKey !== body.cardKey)) {
      return res.status(403).json({ error: "This project is unavailable for editing." });
    }

    // 1. Upload directly to S3 / SeaweedFS when configured on web tier
    if (getServerConfig().s3.art.isConfigured) {
      if (typeof s3Storage.storeContentAddressedArt === "function") {
        await s3Storage.storeContentAddressedArt(pngBytes, "image/png");
      } else {
        await s3Storage.putS3Object({
          key: `sha256/${sha256}.png`,
          body: pngBytes,
          contentType: "image/png",
        });
      }
    }

    // 2. Register durably on spellsource-server (writes S3ArtStorage + Environment ART_BY_HASH + bumps ART_REVISION)
    await gqlClient.executeGraphQL(
      `mutation RegisterAuthoringArt($projectId: String, $cardKey: String, $pngBase64: String!) {
        registerAuthoringArt(projectId: $projectId, cardKey: $cardKey, pngBase64: $pngBase64) {
          sha256
          artUrl
        }
      }`,
      {
        projectId: body.projectId ?? null,
        cardKey: body.cardKey ?? null,
        pngBase64: pngBytes.toString("base64"),
      }
    );

    // 3. Persist art asset metadata row under owner's RLS JWT when projectId is supplied
    await gqlClient.registerArtAsset({
      projectId: body.projectId,
      entry: {
        badge: "ASE",
        ...dimensions,
        scale: 1,
        sha256,
        artUrl,
        prompt: body.prompt || `Assigned pixel art for ${body.cardKey || "card"}`,
        seed: 0,
        modelUri: "pixel-canvas-editor",
        createdAt: new Date().toISOString(),
      },
    });

    res.status(200).json({ sha256, artUrl });
  } catch (err: unknown) {
    recordFailure(err);
    res.status(500).json({ error: "Could not save the artwork. Please try again." });
  }
}
