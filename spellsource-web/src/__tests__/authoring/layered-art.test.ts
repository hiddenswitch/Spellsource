/** @jest-environment node */
import {createHash, randomUUID} from "node:crypto";
import {Readable} from "node:stream";
import type {NextApiRequest, NextApiResponse} from "next";
import layeredArt from "../../pages/api/authoring/layered-art";
import {createBlankAsepriteDocument, writeAsepriteDocument} from "../../lib/aseprite-codec";

const mockCommit = jest.fn();
const mockExecute = jest.fn();
jest.mock("../../server/authoring/request-auth",()=>({requireAuthoringApiAuth:async()=>({userSub:"artist"})}));
jest.mock("../../server/authoring/graphql-data-client",()=>({
  AuthoringGraphQLDataClient: jest.fn().mockImplementation(()=>({
    getSharedCardPreview:async()=>({canEditProject:true,headRevisionId:"current"}),
    getProject:async()=>({headRevisionId:"current",headRevision:{cardsMap:{ice:{cardKey:"ice",cardDesc:{name:"Ice"}}}}}),
    executeGraphQL:mockExecute, commitProjectPatch:mockCommit,
  })),
}));

test("a private save and explicit first-frame assignment preserve layers and reject stale sources",async()=>{
  const bytes = Buffer.from(writeAsepriteDocument(createBlankAsepriteDocument()));
  const query = {project:randomUUID(),card:"ice",asset:"a".repeat(64)};
  const response = {setHeader:jest.fn(),status:jest.fn().mockReturnThis(),json:jest.fn()};
  const post = (params:Record<string,string>)=>layeredArt(Object.assign(Readable.from([bytes]), {
    method:"POST",headers:{"idempotency-key":randomUUID()},query:{...query,...params},
  }) as unknown as NextApiRequest,response as unknown as NextApiResponse);
  mockExecute.mockResolvedValueOnce({saveLayeredArt:{json:{revision:1}}});
  await post({});
  expect(response.json).toHaveBeenCalledWith({revision:1,head:"current"});
  expect(mockCommit).not.toHaveBeenCalled();
  const source = bytes.toString("base64");
  mockExecute.mockResolvedValue({readLayeredArt:source});
  const params = {action:"assign",head:"current",hash:"b".repeat(64),digest:createHash("sha256").update(bytes).digest("hex")};
  await post({...params,digest:"stale"});
  await post({...params,head:"stale"});
  expect(response.status.mock.calls).toEqual([[409],[409]]);
  expect(mockCommit).not.toHaveBeenCalled();
  mockCommit.mockResolvedValueOnce({ok:true,revision:{id:"assigned"}});
  await post(params);
  expect(mockCommit.mock.calls[0][0].proposedCardsMap.ice).toMatchObject({
    artHash:params.hash,asepriteBase64:source,cardDesc:{name:"Ice",art:{sprite:{named:"/art/"+params.hash+".png"}}},
  });
});
