import { pngDimensions } from "../../../lib/png-dimensions";
import { createHash } from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { putS3Object } from "../../../lib/s3-storage";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { getSessionDirect } from "../auth/[...nextauth]";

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
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const session = await getSessionDirect(req);
  const allowDevAnon =
    process.env.NODE_ENV !== "production" &&
    !process.env.KUBERNETES_SERVICE_HOST &&
    process.env.AUTHORING_REQUIRE_GRAPHQL !== "true";
  const userSub = session?.token?.sub || (allowDevAnon ? "dev-local-user" : "");
  const accessToken = (session?.token?.accessToken as string | undefined) ?? "";

  if (!userSub) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const body = (typeof req.body === "string" ? JSON.parse(req.body) : req.body) as {
    projectId?: string;
    cardKey?: string;
    pngBase64?: string;
    prompt?: string;
  };

  if (!body.pngBase64 || typeof body.pngBase64 !== "string") {
    res.status(400).json({ error: "pngBase64 is required" });
    return;
  }

  const trimmed = body.pngBase64.trim();
  const commaIdx = trimmed.indexOf(",");
  const rawBase64 =
    commaIdx >= 0 && trimmed.toLowerCase().startsWith("data:")
      ? trimmed.slice(commaIdx + 1)
      : trimmed;

  const pngBytes = Buffer.from(rawBase64, "base64");
  let dimensions: {width: number; height: number};
  try {
    dimensions = pngDimensions(pngBytes);
  } catch {
    res.status(400).json({ error: "Payload must be a valid PNG image" });
    return;
  }

  const sha256 = createHash("sha256").update(pngBytes).digest("hex").toLowerCase();
  const artUrl = `/art/${sha256}.png`;

  try {
    // 1. Upload directly to S3 / SeaweedFS when configured on web tier
    if (process.env.S3_ENDPOINT_URL || process.env.AWS_ENDPOINT_URL || process.env.S3_ART_BUCKET) {
      await putS3Object({
        key: `sha256/${sha256}.png`,
        body: pngBytes,
        contentType: "image/png",
      }).catch(() => undefined);
    }

    // 2. Register durably on spellsource-server (writes S3ArtStorage + Environment ART_BY_HASH + bumps ART_REVISION)
    const gqlClient = new AuthoringGraphQLDataClient({ userSub, accessToken });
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
        pngBase64: rawBase64,
      }
    );

    // 3. Persist art asset metadata row under owner's RLS JWT when projectId is supplied
    if (body.projectId) {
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
    }

    res.status(200).json({ sha256, artUrl });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
}
