import {recordFailure} from "../../../server/telemetry/tracing";
import type {NextApiRequest, NextApiResponse} from "next";
import {artifactKinds, messageArtifacts, messageUploads} from "../../../lib/authoring-artifacts";
import {AuthoringGraphQLDataClient} from "../../../server/authoring/graphql-data-client";
import {requireAuthoringApiAuth} from "../../../server/authoring/request-auth";

type Row = Parameters<typeof messageArtifacts>[0];
type Page = {nodes: Row[]; pageInfo: {hasNextPage: boolean; endCursor: string | null}};

export default async function artifacts(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, {allowedMethods:["GET"]});
  if (!auth) return;
  const tab = req.query.tab ?? "artifacts";
  if (tab !== "artifacts" && tab !== "uploads") return res.status(400).end();
  const rawKinds = req.query.kind;
  const kinds = new Set(rawKinds === undefined ? [] : Array.isArray(rawKinds) ? rawKinds : [rawKinds]);
  if (kinds.size && (tab === "uploads" || [...kinds].some(kind => !artifactKinds.some(value => value === kind)))) {
    return res.status(400).json({error:"Unknown artifact type."});
  }
  const after = req.query.after;
  if (after !== undefined && (typeof after !== "string" || after.length > 2048)) return res.status(400).end();
  try {
    const client = new AuthoringGraphQLDataClient(auth);
    const isUploads = tab === "uploads";
    const {allAuthoringChatMessages: page} = await client.executeGraphQL<{allAuthoringChatMessages: Page}>(
      isUploads
        ? `query WorkshopUploadHistory($owner: String!, $after: Cursor) {
            allAuthoringChatMessages(first: 20, after: $after, condition: {authorSub: $owner, role: "user"},
              orderBy: [CREATED_AT_DESC, ID_DESC]) {
              nodes { id authorSub role projectId threadId partsJson }
              pageInfo {hasNextPage endCursor}
            }
          }`
        : `query WorkshopArtifactHistory($after: Cursor) {
            allAuthoringChatMessages(first: 20, after: $after, condition: {role: "assistant"},
              orderBy: [CREATED_AT_DESC, ID_DESC]) {
              nodes { id authorSub role projectId threadId partsJson }
              pageInfo {hasNextPage endCursor}
            }
          }`,
      isUploads ? {owner: auth.userSub, after: after ?? null} : {after: after ?? null});
    const items = page.nodes.flatMap(isUploads ? messageUploads : messageArtifacts);
    return res.json({items:kinds.size ? items.filter(item => kinds.has(item.kind)) : items, after:page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null});
  } catch (error) {
    recordFailure(error);
    return res.status(502).json({error:"Could not load artifacts."});
  }
}
