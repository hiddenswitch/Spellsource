import type { NextApiRequest, NextApiResponse } from "next";
import { requireAuthoringApiAuth } from "../../../server/authoring/request-auth";
import { PreviewInputError, renderCardImage } from "../../../server/card-image";

export const config = { api: { bodyParser: { sizeLimit: "3mb" } } };

export default async function draftImage(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") return res.setHeader("Allow", "POST").status(405).end();
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["POST"] });
  if (!auth) return;
  if (
    !req.body ||
    typeof req.body !== "object" ||
    Array.isArray(req.body) ||
    typeof req.body.name !== "string" ||
    req.body.name.length > 200 ||
    typeof (req.body.description ?? "") !== "string" ||
    (req.body.description?.length ?? 0) > 6000
  ) {
    return res.status(400).json({ error: "Invalid card for preview." });
  }
  const named = req.body.art?.sprite?.named;
  if (
    named &&
    (typeof named !== "string" ||
      (!named.startsWith("data:image/png;base64,") &&
        (/[:/\\]/.test(named) || /^[a-f0-9]{64}$/i.test(named))))
  ) {
    return res.status(422).json({ error: "Supply sprite pixels or a built-in sprite name." });
  }
  try {
    const png = await renderCardImage(req.body, undefined, req.query?.view === "portrait");
    return res.setHeader("Content-Type", "image/png").status(200).send(png);
  } catch (err) {
    return res
      .status(err instanceof PreviewInputError ? 422 : 503)
      .json({
        error:
          err instanceof PreviewInputError
            ? err.message
            : "The card preview is temporarily unavailable.",
      });
  }
}
