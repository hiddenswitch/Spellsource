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
