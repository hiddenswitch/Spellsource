import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { editorReference } from "../../../lib/besprited-operations";
import { answerEditor, closeEditor, openEditor, pollEditor } from "../../../server/authoring/besprited-session";
import { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { requireAuthoringApiAuth } from "../../../server/authoring/request-auth";

export const config = { api: { bodyParser: { sizeLimit: "5mb" } } };
const session = z.object({ project: z.string().uuid(), session: z.string().uuid() });
const request = z.discriminatedUnion("kind", [
  editorReference.extend({ kind: z.literal("open") }),
  session.extend({ kind: z.literal("poll") }),
  session.extend({ kind: z.literal("close") }),
  session.extend({
    kind: z.literal("reply"),
    id: z.string().uuid(),
    reply: z.union([
      z.object({ error: z.string().min(1).max(500) }),
      z.object({
        png: z
          .string()
          .min(40)
          .max(6000000)
          .regex(/^iVBORw0KGgo[A-Za-z0-9+/=]+$/),
        revision: z.number().int().positive().optional(),
      }),
    ]),
  }),
]);

export default async function besprited(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods: ["POST"] });
  if (!auth) return;
  const parsed = request.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid editor request." });
  const op = parsed.data;
  if (op.kind === "open") {
    const client = new AuthoringGraphQLDataClient(auth);
    if (!(await client.getProject(op.project))) return res.status(404).end();
    return res.json({ session: await openEditor(auth.userSub, op) });
  }
  if (op.kind === "close") {
    await closeEditor(auth.userSub, op.project, op.session);
    return res.status(204).end();
  }
  if (op.kind === "reply") {
    const saved = await answerEditor(auth.userSub, op.project, op.session, op.id, op.reply);
    return res.status(saved ? 200 : 409).end();
  }
  const command = await pollEditor(auth.userSub, op.project, op.session);
  return command === undefined ? res.status(410).end() : res.json({ command });
}
