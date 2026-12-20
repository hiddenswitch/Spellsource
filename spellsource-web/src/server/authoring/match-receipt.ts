import { decode, encode } from "next-auth/jwt";
import type { NextApiResponse } from "next";
import { getServerConfig } from "../config";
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
  const { sessionSecret } = getServerConfig().auth;
  if (!sessionSecret) throw new Error("Match receipts require the configured session secret.");
  return sessionSecret;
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

type MatchOrigin = {operation?:string; deckId?:string; queueId?:string; botDeckId?:string; fromSnapshotId?:string; threadId?: string; toolCallId?: string; sourceMessageId?: string; projectId?: string};
type OriginRow = {id:string; role:string; status:string; authorSub:string; projectId:string; threadId:string; partsJson?:unknown};

export class MatchOriginError extends Error {}

function hasMatchSetup(row: OriginRow, origin: MatchOrigin) {
  return Array.isArray(row.partsJson) && row.partsJson.some(part => {
    if (part?.toolCallId !== origin.toolCallId) return false;
    const data = {...part.output,...part.output?.structured};
    if (data.matchSetup) {
      const setup = data.matchSetup;
      if (origin.operation === "start_constructed_bot_match") return setup.kind === "constructed"
        && setup.deckId === origin.deckId && setup.botDeckId === origin.botDeckId && setup.queueId === origin.queueId;
      return setup.kind !== "constructed" && setup.fromSnapshotId === origin.fromSnapshotId;
    }
    if (data.kind === "data-liveSession" && data.session?.projectId === row.projectId)
      return (data.session.originSnapshotId ?? undefined) === origin.fromSnapshotId;
    if (!origin.fromSnapshotId) return false;
    return data.snapshot?.id === origin.fromSnapshotId || (data.operation === "list_snapshots" &&
      Array.isArray(data.snapshots) && data.snapshots.some((s:{id?:string}) => s.id === origin.fromSnapshotId));
  });
}

// Mastra can emit a playable tool result before it commits the assistant's final parts.
export async function awaitMatchSetup(client: AuthoringGraphQLDataClient, userSub: string, origin: MatchOrigin) {
  if (!origin.toolCallId && !origin.threadId) return;
  if (!origin.threadId || !origin.toolCallId || origin.toolCallId.length > 256)
    throw new MatchOriginError("This match setup is missing its conversation reference.");
  let id = origin.sourceMessageId;
  function owned(row: OriginRow) {
    return row.authorSub === userSub && row.projectId === origin.projectId && row.threadId === origin.threadId && row.role === "assistant";
  }
  if (!id) {
    // Previously saved tool results predate sourceMessageId.
    const rows = (await client.getThreadMessages(origin.threadId)).filter(owned);
    const saved = rows.filter(row => row.status === "COMPLETE" && hasMatchSetup(row,origin));
    if (saved.length === 1) return saved[0].id;
    if (saved.length > 1) throw new MatchOriginError("Open the original message to start this match.");
    id = rows.reverse().find(row => row.status === "STREAMING")?.id;
  }
  const expires = Date.now() + 20_000;
  while (id) {
    const {authoringChatMessageById: row} = await client.executeGraphQL<{authoringChatMessageById?:OriginRow | null}>(
      "query MatchSetupStatus($id:UUID!) { authoringChatMessageById(id:$id) { id projectId threadId authorSub role status partsJson } }", {id});
    if (!row || !owned(row)) break;
    if (row.status === "COMPLETE" && hasMatchSetup(row,origin)) return row.id;
    if (row.status !== "STREAMING") break;
    if (Date.now() >= expires) throw new MatchOriginError("This reply is still saving. Press Play again when it finishes.");
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new MatchOriginError("The saved reply does not contain this match setup. Reopen its conversation and try again.");
}

export async function recordMatchOrigin(client: AuthoringGraphQLDataClient, sessionId: string, origin?: MatchOrigin) {
  if (!origin?.threadId || !origin.toolCallId) return;
  const result = await client.executeGraphQL<{recordWorkshopPosition?:{boolean:boolean}}>(
    "mutation BindWorkshopPosition($input:RecordWorkshopPositionInput!){recordWorkshopPosition(input:$input){boolean}}",
    {input:{targetMessage:origin.sourceMessageId, targetThread:origin.threadId,toolCall:origin.toolCallId,
      matchSession:sessionId,positionId:origin.fromSnapshotId ?? null}}
  );
  if (!result.recordWorkshopPosition?.boolean) throw new MatchOriginError("The match could not be saved to its conversation.");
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
  if (session.sessionId && origin?.threadId && origin.toolCallId && origin.projectId) {
    const sourceMessageId = await awaitMatchSetup(client,viewer(accessToken)!,origin);
    await recordMatchOrigin(client,session.sessionId,{...origin,sourceMessageId});
  }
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
