import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { clientFailureSources } from "../../../lib/workshop-client-error";
import { recordFailure, runWithChildSpan, sanitizeTelemetryString } from "../../../server/telemetry/tracing";

export const config = { api: { bodyParser: { sizeLimit: "32kb" } } };
const report = z.object({
  source: z.enum(clientFailureSources),
  name: z.string().max(100),
  message: z.string().max(4096),
  stack: z.string().max(8192).optional(),
  buildId: z
    .string()
    .regex(/^[\w.-]{1,200}$/)
    .optional(),
  action: z.string().max(150).optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  dpr: z.number().optional(),
  heapBytes: z.number().int().nonnegative().optional(),
});
function clean(value: string) {
  return sanitizeTelemetryString(value.replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, "$1").replace(/\b(accessToken|playerKey|playerSecret|resumeToken|joinToken|authorization)\s*[=:]\s*[^\s&]+/gi, "$1=[REDACTED]"));
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  if (!req.headers["content-type"]?.startsWith("application/json") || (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) return res.status(403).end();
  const parsed = report.safeParse(req.body);
  if (!parsed.success) return res.status(400).end();
  const { source, name, message, stack, buildId, width, height, dpr, action } = parsed.data;
  await runWithChildSpan(
    "spellsource.client." + source,
    {
      attributes: {
        "spellsource.webgl.build_id": buildId,
        "spellsource.canvas.width": width,
        "spellsource.canvas.height": height,
        "spellsource.canvas.dpr": dpr,
        "spellsource.webgl.heap_bytes": parsed.data.heapBytes,
        "spellsource.action": action && clean(action),
      },
    },
    async (span) => {
      const error = new Error(clean(message));
      error.name = clean(name);
      error.stack = stack ? clean(stack) : undefined;
      recordFailure(error, span);
    }
  );
  res.status(204).end();
}
