import type { NextApiRequest, NextApiResponse } from "next";
import { renderOpenAiCreditPrometheusMetrics } from "../../server/authoring/openai-credit-metrics";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    res.status(405).end("Method Not Allowed");
    return;
  }
  const body = await renderOpenAiCreditPrometheusMetrics();
  res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.status(200).send(body);
}
