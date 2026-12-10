import { decode, encode } from "next-auth/jwt";
import type { NextApiResponse } from "next";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";

type Seat = {
  id?: string;
  sessionId?: string;
  serverGameId?: number | string | null;
  gameId?: string;
  playerKey?: string;
  playerSecret?: string;
};

function viewer(accessToken: string) {
  try {
    const subject = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString()).sub;
    return typeof subject === "string" ? subject : null;
  } catch {
    return null;
  }
}

function secret() {
  if (!process.env.NEXTAUTH_SECRET) throw new Error("Match receipts require the configured session secret.");
  return process.env.NEXTAUTH_SECRET;
}

export async function matchCredentials(accessToken: string, seat: Seat) {
  const sub = viewer(accessToken);
  const gameId = seat.serverGameId ?? seat.gameId;
  if (!sub || !gameId) throw new Error("The game server did not supply a resumable seat.");
  const resumeToken = await encode({ secret: secret(), maxAge: 7 * 86400, token: {
    purpose: "authoring-match", sub, serverGameId: String(gameId), sessionId: seat.sessionId ?? seat.id,
    playerKey: seat.playerKey, playerSecret: seat.playerSecret,
  } });
  return { webglAccessToken: accessToken, resumeToken };
}

export async function readMatchReceipt(accessToken: string, token: unknown) {
  if (typeof token !== "string" || !token || !accessToken) return null;
  const receipt = await decode({token, secret: secret()}).catch(() => null);
  if (!receipt || receipt.purpose !== "authoring-match" || !receipt.sub || receipt.sub !== viewer(accessToken)
      || typeof receipt.serverGameId !== "string") return null;
  return {
    serverGameId: receipt.serverGameId,
    sessionId: typeof receipt.sessionId === "string" ? receipt.sessionId : undefined,
    playerKey: typeof receipt.playerKey === "string" ? receipt.playerKey : undefined,
    playerSecret: typeof receipt.playerSecret === "string" ? receipt.playerSecret : undefined,
  };
}

type MatchOrigin = {threadId?: string; toolCallId?: string};

export async function recordMatchOrigin(client: AuthoringGraphQLDataClient, sessionId: string, origin?: MatchOrigin) {
  if (!origin?.threadId || !origin.toolCallId || origin.toolCallId.length > 256) return;
  // Resuming retries this idempotent write if the game started before the reply was persisted.
  try {
    await client.executeGraphQL(
      "mutation RecordWorkshopMatch($input:RecordWorkshopMatchInput!){recordWorkshopMatch(input:$input){boolean}}",
      {input:{targetThread:origin.threadId,toolCall:origin.toolCallId,matchSession:sessionId}}
    );
  } catch { console.warn("Could not record Workshop match history."); }
}

export async function resumeMatch(client: AuthoringGraphQLDataClient, accessToken: string, token: unknown, res: NextApiResponse, origin?: MatchOrigin) {
  res.setHeader("Cache-Control", "private, no-store");
  const session = await readMatchReceipt(accessToken, token);
  if (!session) {
    res.status(403).json({error: "This saved seat is unavailable for the current player."});
    return;
  }
  // An authoring seat stays parked while another reply is open. Its UUID disambiguates
  // numeric game IDs after a server restart. Constructed games still use the active seat.
  if (session.sessionId) await recordMatchOrigin(client,session.sessionId,origin);
  let active: boolean;
  if (session.sessionId) {
    const {authoringMatchState} = await client.executeGraphQL<{
      authoringMatchState?: { gameId: string; gameOver?: unknown } | null;
    }>("query ResumeSeat($id:String!, $game:String!) { authoringMatchState(sessionId:$id, gameId:$game) { gameId gameOver { winningPlayerId } } }",
      {id:session.sessionId, game:session.serverGameId});
    active = authoringMatchState?.gameId === session.serverGameId && !authoringMatchState.gameOver;
  } else {
    const state = await client.executeGraphQL<{isInMatch?: string | null}>("query { isInMatch }");
    active = state.isInMatch === session.serverGameId;
  }
  if (!active) {
    res.status(410).json({error: "This match has ended. You can restart it with the original setup."});
    return;
  }
  res.status(200).json({session, webglAccessToken: accessToken, resumeToken: token});
}


// Retire only the signed seat the user explicitly restarted, after its replacement is ready.
export async function retirePreviousMatch(client: AuthoringGraphQLDataClient, accessToken: string, previousToken: unknown, nextId?: string) {
  if (!previousToken) return;
  const prior = await readMatchReceipt(accessToken, previousToken);
  if (!prior?.sessionId || !prior.playerSecret || prior.sessionId === nextId) return;
  await client.executeGraphQL(
    "mutation RetirePreviousSeat($id:String!, $secret:String!) { retireAuthoringMatch(sessionId:$id, playerSecret:$secret) }",
    {id: prior.sessionId, secret: prior.playerSecret}
  );
}
