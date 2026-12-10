import type {NextApiRequest, NextApiResponse} from "next";
import {messageArtifacts} from "../../../lib/authoring-artifacts";
import {AuthoringGraphQLDataClient} from "../../../server/authoring/graphql-data-client";
import {requireAuthoringApiAuth} from "../../../server/authoring/request-auth";

type Row = Parameters<typeof messageArtifacts>[0];
type Page = {nodes: Row[]; pageInfo: {hasNextPage: boolean; endCursor: string | null}};

export default async function artifacts(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, {allowedMethods:["GET"]});
  if (!auth) return;
  const after = req.query.after;
  if (after !== undefined && (typeof after !== "string" || after.length > 2048)) return res.status(400).end();
  try {
    const client = new AuthoringGraphQLDataClient(auth);
    const {allAuthoringChatMessages: page} = await client.executeGraphQL<{allAuthoringChatMessages: Page}>(
      `query WorkshopArtifactHistory($owner: String!, $after: Cursor) {
        allAuthoringChatMessages(first: 20, after: $after, condition: {authorSub: $owner, role: "assistant"},
          orderBy: [CREATED_AT_DESC, ID_DESC]) {
          nodes { projectId threadId partsJson }
          pageInfo {hasNextPage endCursor}
        }
      }`, {owner: auth.userSub, after: after ?? null});
    return res.json({items:page.nodes.flatMap(messageArtifacts), after:page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null});
  } catch {
    return res.status(502).json({error:"Could not load artifacts."});
  }
}
