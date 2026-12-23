import {recordFailure, runWithChildSpan} from "../../../server/telemetry/tracing";
import type {NextApiRequest, NextApiResponse} from "next";
import {buildSchema, execute, parse} from "graphql";
import {encodeIndex, searchEntries, searchOperation} from "../../../lib/workshop-search";
import type {WorkshopSourceMessage} from "../../../lib/authoring-artifacts";
import {AuthoringGraphQLDataClient} from "../../../server/authoring/graphql-data-client";
import {requireAuthoringApiAuth} from "../../../server/authoring/request-auth";

const schema = buildSchema(`
  type WorkshopSearchPage { gzipBase64: String!, after: String }
  type Query { workshopSearch(after: String): WorkshopSearchPage! }
`);
const document = parse(searchOperation);

export default async function search(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control","private, no-store");
  const auth = await requireAuthoringApiAuth(req,res,{allowedMethods:["POST"]});
  if (!auth) return;
  const after = req.body?.variables?.after;
  if (req.body?.query !== searchOperation || (after != null && (typeof after !== "string" || after.length > 2048)))
    return res.status(400).end();
  const client = new AuthoringGraphQLDataClient(auth);
  const result = await execute({schema,document,variableValues:{after},rootValue:{
    workshopSearch: () => runWithChildSpan("workshop.search.index", {}, async () => {
      const {allAuthoringChatMessages: page} = await client.executeGraphQL<{
        allAuthoringChatMessages: {nodes: WorkshopSourceMessage[], pageInfo:{hasNextPage:boolean,endCursor:string}}
      }>(`query WorkshopSearchSource($owner:String!, $after:Cursor) {
        allAuthoringChatMessages(first:32, after:$after, condition:{authorSub:$owner}, orderBy:[CREATED_AT_DESC, ID_DESC]) {
          nodes { id role authorSub projectId threadId partsJson }
          pageInfo { hasNextPage endCursor }
        }
      }`,{owner:auth.userSub,after});
      const entries = page.nodes.filter(row => row.authorSub === auth.userSub).flatMap(searchEntries);
      return {gzipBase64:Buffer.from(encodeIndex(entries)).toString("base64"),
        after:page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null};
    })
  }});
  if (result.errors?.length) {
    recordFailure(result.errors[0].originalError ?? result.errors[0]);
    return res.status(502).json({errors:[{message:"Search is temporarily unavailable."}]});
  }
  res.json(result);
}
