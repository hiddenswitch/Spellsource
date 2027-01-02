import type { NextApiRequest, NextApiResponse } from "next";
import { websiteVersion } from "../../lib/public-config";
import { getServerConfig } from "../../server/config";

export interface PublicRuntimeConfigResponse {
  gaMeasurementId: string | null;
  baseUrl: string;
  version?: string;
}

export default function handler(
  req: NextApiRequest,
  res: NextApiResponse<PublicRuntimeConfigResponse>
) {
  if (req.method && req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    res.status(405).end();
    return;
  }

  const { gaMeasurementId, publicBaseUrl } = getServerConfig();

  // Failed response recovery needs the current deployment, even when the
  // analytics configuration for this page was previously cached.
  const checkVersion = req.query?.version === "1";
  res.setHeader(
    "Cache-Control",
    checkVersion ? "private, no-store, max-age=0" : "public, max-age=60, stale-while-revalidate=300"
  );
  const config: PublicRuntimeConfigResponse = {gaMeasurementId, baseUrl: publicBaseUrl};
  if (checkVersion) config.version = websiteVersion;
  return res.status(200).json(config);
}
