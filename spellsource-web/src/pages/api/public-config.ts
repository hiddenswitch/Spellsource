import type { NextApiRequest, NextApiResponse } from "next";
import { normalizeGaMeasurementId } from "../../components/GoogleAnalytics";

export interface PublicRuntimeConfigResponse {
  gaMeasurementId: string | null;
  baseUrl: string;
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

  const gaMeasurementId = normalizeGaMeasurementId(
    process.env.GA_MEASUREMENT_ID || process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID
  );
  const baseUrl = process.env.BASE_URL || "https://spellsource.com";

  res.setHeader(
    "Cache-Control",
    "public, max-age=60, stale-while-revalidate=300"
  );
  res.status(200).json({
    gaMeasurementId,
    baseUrl,
  });
}
