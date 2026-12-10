import type {NextApiRequest, NextApiResponse} from "next";
import {messageArtifacts, messageUploads} from "../../../lib/authoring-artifacts";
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
  const after = req.query.after;
  if (after !== undefined && (typeof after !== "string" || after.length > 2048)) return res.status(400).end();
  try {
    const client = new AuthoringGraphQLDataClient(auth);
    const {allAuthoringChatMessages: page} = await client.executeGraphQL<{allAuthoringChatMessages: Page}>(
      `query WorkshopArtifactHistory($owner: String!, $after: Cursor, $role: String!) {
        allAuthoringChatMessages(first: 20, after: $after, condition: {authorSub: $owner, role: $role},
          orderBy: [CREATED_AT_DESC, ID_DESC]) {
          nodes { id authorSub role projectId threadId partsJson }
          pageInfo {hasNextPage endCursor}
        }
      }`, {owner: auth.userSub, after: after ?? null, role:tab === "uploads" ? "user" : "assistant"});
    return res.json({items:page.nodes.flatMap(tab === "uploads" ? messageUploads : messageArtifacts), after:page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null});
  } catch {
    return res.status(502).json({error:"Could not load artifacts."});
  }
}
