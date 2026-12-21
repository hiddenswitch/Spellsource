/** @jest-environment node */
import type {NextApiRequest, NextApiResponse} from "next";
import {randomUUID} from "crypto";
import {ChatRun} from "../../server/authoring/chat-runs";
import handler from "../../pages/api/authoring/chat-queue";

const mockThread = jest.fn();
const mockHistory = jest.fn();
jest.mock("../../server/authoring/graphql-data-client", () => ({
  AuthoringGraphQLDataClient: jest.fn(() => ({getThreadMessages:mockHistory, canReadThread:mockThread})),
}));
jest.mock("../../server/authoring/request-auth", () => ({
  requireAuthoringApiAuth: async () => ({userSub:"owner",accessToken:"token"}),
  parseNextApiJsonBody: (req:NextApiRequest) => req.body,
}));

const threadId = "testThread";
const messageId = "testMessage";
const send = async (method: string, fields: Record<string,unknown> = {}) => {
  const req = {method, query:{threadId}, body:{threadId,...fields}} as unknown as NextApiRequest;
  const res = {setHeader:jest.fn(),status:jest.fn().mockReturnThis(),json:jest.fn()};
  await handler(req, res as unknown as NextApiResponse);
  return {status:res.status.mock.calls[0][0], body:res.json.mock.calls[0][0]};
};
it("defaults to steer, guards ownership and rejects malformed, stale, and unauthorized edits", async () => {
  const run = await ChatRun.claim({threadId, messageId, projectId:"p", gqlClient:null});
  const item = {messageId,id:randomUUID(),text:"please revise"};
  try {
    mockThread.mockResolvedValue(false);
    expect((await send("GET")).status).toBe(404);
    mockThread.mockResolvedValue(true);
    mockHistory.mockResolvedValue([{role:"assistant",authorSub:"stranger",id:messageId}]);
    expect((await send("POST",item)).status).toBe(403);
    mockHistory.mockResolvedValue([{role:"assistant",authorSub:"owner",id:messageId}]);
    expect((await send("POST",{...item,text:"  "})).status).toBe(400);
    expect((await send("POST",{...item,mode:"system"})).status).toBe(400);
    expect((await send("POST",item)).body).toEqual({activeId:messageId,pending:[{...item, mode:"steer"}]});
    expect((await send("GET")).body.pending).toHaveLength(1);
    expect((await send("DELETE",{id:item.id})).body.pending).toEqual([]);
    await run.finish();
    expect((await send("POST",{...item,id:randomUUID()})).status).toBe(409);
    // Omitting messageId queues an unbound steer immediately without waiting for the response to start
    const preStart = {id:randomUUID(),text:"queue before start"};
    const preStartRes = await send("POST", preStart);
    expect(preStartRes.status).toBe(200);
    expect(preStartRes.body.pending).toEqual([{...preStart, messageId:"", mode:"steer"}]);
    expect((await send("DELETE",{id:preStart.id})).body.pending).toEqual([]);
  } finally {await run.finish();}
});
