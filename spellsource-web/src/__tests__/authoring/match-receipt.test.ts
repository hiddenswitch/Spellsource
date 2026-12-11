/** @jest-environment node */
import type { NextApiResponse } from "next";
import { matchCredentials, resumeMatch, retirePreviousMatch } from "../../server/authoring/match-receipt";
import type { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";

test("a match receipt restores only its authenticated viewer and original live game", async () => {
  const savedSecret = process.env.NEXTAUTH_SECRET;
  process.env.NEXTAUTH_SECRET = "test-match-receipts";
  const token = (sub: string) => "test." + Buffer.from(JSON.stringify({sub})).toString("base64url") + ".test";
  const query = jest.fn().mockResolvedValue({isInMatch:"game-a"});
  const client = {executeGraphQL:query} as unknown as AuthoringGraphQLDataClient;
  const reply = {setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn()};
  const res = reply as unknown as NextApiResponse;
  try {
    const owner = token("player-a");
    const {resumeToken} = await matchCredentials(owner,{sessionId:"uuid-a",gameId:"game-a",playerKey:"seat",playerSecret:"secret"});
    expect(resumeToken).not.toContain("secret");
    await resumeMatch(client,token("player-b"),resumeToken,res);
    expect(reply.status).toHaveBeenLastCalledWith(403);
    expect(query).not.toHaveBeenCalled();
    query.mockResolvedValueOnce({authoringMatchState:{gameId:"game-a"}});
    await resumeMatch(client,owner,resumeToken,res);
    expect(reply.json).toHaveBeenLastCalledWith({resumeToken,webglAccessToken:owner,
      session:{sessionId:"uuid-a",serverGameId:"game-a",playerKey:"seat",playerSecret:"secret"}});
    query.mockResolvedValueOnce({authoringMatchState:null});
    await resumeMatch(client,owner,resumeToken,res);
    expect(reply.status).toHaveBeenLastCalledWith(410);
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("authoringMatchState"), {id:"uuid-a",game:"game-a"});
    query.mockResolvedValue({authoringMatchState:{gameId:"another-game"}});
    await resumeMatch(client,owner,resumeToken,res);
    expect(reply.status).toHaveBeenLastCalledWith(410);
    await retirePreviousMatch(client,owner,resumeToken,"uuid-a");
    await retirePreviousMatch(client,owner,resumeToken,"uuid-b");
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("retireAuthoringMatch"),{id:"uuid-a",secret:"secret"});
    const constructed = await matchCredentials(owner,{gameId:"game-z"});
    query.mockResolvedValue({isInMatch:"another-game"});
    await resumeMatch(client,owner,constructed.resumeToken,res);
    expect(reply.status).toHaveBeenLastCalledWith(410);
  } finally {
    if (savedSecret === undefined) delete process.env.NEXTAUTH_SECRET;
    else process.env.NEXTAUTH_SECRET = savedSecret;
  }
});

test("Play waits for the exact owner-scoped setup to finish saving and rejects an unbound match", async () => {
  const {awaitMatchSetup, recordMatchOrigin} = await import("../../server/authoring/match-receipt");
  const origin = {threadId:"thread", toolCallId:"play", projectId:"project", sourceMessageId:"reply"};
  const row = {id:"reply", role:"assistant", authorSub:"owner", projectId:"project", threadId:"thread", status:"STREAMING", partsJson:[] as unknown[]};
  const query = jest.fn(async (operation:string) => operation.includes("MatchSetupStatus") ?
    {authoringChatMessageById:row} : {recordWorkshopMatch:{boolean:false}});
  const client = {executeGraphQL:query} as unknown as AuthoringGraphQLDataClient;
  let launched = false;
  const play = awaitMatchSetup(client,"owner",origin).then(() => {launched = true;});
  await Promise.resolve();
  expect(launched).toBe(false);
  await expect(awaitMatchSetup(client,"other-owner",origin)).rejects.toThrow("saved reply");
  row.status = "COMPLETE";
  row.partsJson = [{toolCallId:"play",output:{matchSetup:{mode:"BOT"}}}];
  await play;
  expect(launched).toBe(true);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("MatchSetupStatus"),{id:"reply"});
  await expect(awaitMatchSetup(client,"owner",{...origin,toolCallId:"another-call"})).rejects.toThrow("saved reply");
  await expect(recordMatchOrigin(client,"game",origin)).rejects.toThrow("could not be saved");
});

test("match sources resolve a selected saved position against the owned assistant message", async () => {
  const {awaitMatchSetup}=await import("../../server/authoring/match-receipt");
  const scope={projectId:"project",threadId:"thread",toolCallId:"play"};
  const session={originSnapshotId:"first",projectId:"project"};
  const sources=[
    {kind:"data-snapshotsList",operation:"list_snapshots",snapshots:[{id:"first"},{id:"second"},{id:"first"}]},
    {kind:"data-snapshotSaved",snapshot:{id:"first"}},
    {kind:"data-liveSession",session},
  ];
  for (const output of sources) {
    const message={id:"exact-message",projectId:"project",threadId:"thread",role:"assistant",status:"COMPLETE",authorSub:"owner",
      partsJson:[{toolCallId:"play",output:{structured:output}}]};
    const client={getThreadMessages:async()=>[message]} as unknown as AuthoringGraphQLDataClient;
    expect(await awaitMatchSetup(client,"owner",{...scope,fromSnapshotId:"first"})).toBe(message.id);
    await expect(awaitMatchSetup(client,"owner",{...scope,fromSnapshotId:"absent"})).rejects.toThrow("saved reply");
    await expect(awaitMatchSetup(client,"other",{...scope,fromSnapshotId:"first"})).rejects.toThrow("saved reply");
  }
});
