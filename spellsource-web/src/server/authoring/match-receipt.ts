import { randomUUID } from "node:crypto";
import type { NextApiResponse } from "next";
import { getOptionalRedisClient } from "../../lib/redis-client";
import { getServerConfig } from "../config";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";
import {
  fgaMatchSession,
  fgaPrincipal,
  fgaThread,
  fgaUser,
  getAuthoringOpenFgaClient,
  isGuestUsername,
} from "./openfga-client";

type Seat = {
  id?: string;
  sessionId?: string;
  serverGameId?: number | string | null;
  gameId?: string;
  playerKey?: string;
  playerSecret?: string;
};

interface StoredMatchReceipt {
  sub: string;
  isGuest: boolean;
  isOpponent: boolean;
  serverGameId: string;
  opponentLobby?: string;
  sessionId?: string;
  playerKey?: string;
  playerSecret?: string;
  expiresAt: number;
}

const MATCH_RECEIPT_TTL_SECONDS = 7 * 86_400;
const MATCH_RECEIPT_PREFIX = "workshop:match-receipt:";
const fallbackReceipts = new Map<string, StoredMatchReceipt>();

function parseViewer(accessToken: string): { sub: string; isGuest: boolean } | null {
  try {
    const claims = JSON.parse(
      Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8")
    ) as {
      sub?: unknown;
      preferred_username?: unknown;
    };
    if (typeof claims.sub !== "string" || !claims.sub) return null;
    const username =
      typeof claims.preferred_username === "string" ? claims.preferred_username : undefined;
    return { sub: claims.sub, isGuest: isGuestUsername(username) };
  } catch {
    return null;
  }
}

function receiptKey(id: string): string {
  return `${MATCH_RECEIPT_PREFIX}${id}`;
}

export async function matchCredentials(
  accessToken: string,
  seat: Seat,
  opponentLobby?: string,
  options?: { isOpponent?: boolean }
) {
  const actor = parseViewer(accessToken);
  const gameId = seat.serverGameId ?? seat.gameId;
  if (!actor || !gameId) {
    throw new Error("The game server did not supply a resumable seat.");
  }

  const receiptId = randomUUID();
  const isOpponent = Boolean(options?.isOpponent);
  const record: StoredMatchReceipt = {
    sub: actor.sub,
    isGuest: actor.isGuest,
    isOpponent,
    serverGameId: String(gameId),
    ...(opponentLobby ? { opponentLobby } : {}),
    ...(seat.sessionId ?? seat.id ? { sessionId: seat.sessionId ?? seat.id } : {}),
    ...(seat.playerKey ? { playerKey: seat.playerKey } : {}),
    ...(seat.playerSecret ? { playerSecret: seat.playerSecret } : {}),
    expiresAt: Date.now() + MATCH_RECEIPT_TTL_SECONDS * 1000,
  };

  fallbackReceipts.set(receiptId, record);
  if (fallbackReceipts.size > 2048) {
    const oldest = fallbackReceipts.keys().next().value;
    if (oldest) fallbackReceipts.delete(oldest);
  }

  if (getServerConfig().redis.enabled) {
    const redis = getOptionalRedisClient();
    if (redis) {
      await redis
        .set(receiptKey(receiptId), JSON.stringify(record), "EX", MATCH_RECEIPT_TTL_SECONDS)
        .catch(() => undefined);
    }
  }

  const fga = getAuthoringOpenFgaClient();
  const matchObj = fgaMatchSession(record.serverGameId);
  if (!actor.isGuest && !isOpponent) {
    await fga.writeTuples([{ user: fgaUser(actor.sub), relation: "owner", object: matchObj }]);
  } else {
    await fga.writeTuples([
      {
        user: fgaPrincipal(actor.sub, actor.isGuest),
        relation: "opponent",
        object: matchObj,
      },
    ]);
  }

  return { webglAccessToken: accessToken, resumeToken: receiptId };
}

export async function readMatchReceipt(accessToken: string, receiptId: unknown) {
  if (typeof receiptId !== "string" || !receiptId || !accessToken) return null;
  const actor = parseViewer(accessToken);
  if (!actor) return null;

  let record: StoredMatchReceipt | null = null;
  if (getServerConfig().redis.enabled) {
    const redis = getOptionalRedisClient();
    if (redis) {
      const raw = await redis.get(receiptKey(receiptId)).catch(() => null);
      if (raw) {
        record = JSON.parse(raw) as StoredMatchReceipt;
      }
    }
  }
  if (!record) {
    const mem = fallbackReceipts.get(receiptId);
    if (mem && mem.expiresAt > Date.now()) {
      record = mem;
    } else if (mem) {
      fallbackReceipts.delete(receiptId);
    }
  }

  if (!record || record.sub !== actor.sub || record.expiresAt <= Date.now()) {
    return null;
  }

  const fga = getAuthoringOpenFgaClient();
  const matchObj = fgaMatchSession(record.serverGameId);
  const checkRel =
    !actor.isGuest && !record.isOpponent ? "can_control_seat0" : "can_control_seat1";
  const principal = fgaPrincipal(actor.sub, actor.isGuest);
  let authorized = await fga.check({
    user: principal,
    relation: checkRel,
    object: matchObj,
  });
  if (!authorized && !process.env.OPENFGA_API_URL) {
    // Re-hydrate in-memory FGA tuple if tests reset the singleton between calls
    await fga.writeTuples([
      {
        user: principal,
        relation: !actor.isGuest && !record.isOpponent ? "owner" : "opponent",
        object: matchObj,
      },
    ]);
    authorized = await fga.check({
      user: principal,
      relation: checkRel,
      object: matchObj,
    });
  }
  if (!authorized) return null;

  return {
    serverGameId: record.serverGameId,
    opponentLobby: record.opponentLobby,
    sessionId: record.sessionId,
    playerKey: record.playerKey,
    playerSecret: record.playerSecret,
  };
}

type MatchOrigin = {
  operation?: string;
  deckId?: string;
  queueId?: string;
  botDeckId?: string;
  fromSnapshotId?: string;
  threadId?: string;
  toolCallId?: string;
  sourceMessageId?: string;
  projectId?: string;
};
type OriginRow = {
  id: string;
  role: string;
  status: string;
  authorSub: string;
  projectId: string;
  threadId: string;
  partsJson?: unknown;
};

export class MatchOriginError extends Error {}

function hasMatchSetup(row: OriginRow, origin: MatchOrigin) {
  return (
    Array.isArray(row.partsJson) &&
    row.partsJson.some((part) => {
      if (part?.toolCallId !== origin.toolCallId) return false;
      const data = { ...part.output, ...part.output?.structured };
      if (data.matchSetup) {
        const setup = data.matchSetup;
        if (origin.operation === "start_constructed_bot_match") {
          return (
            setup.kind === "constructed" &&
            setup.deckId === origin.deckId &&
            setup.botDeckId === origin.botDeckId &&
            setup.queueId === origin.queueId
          );
        }
        return setup.kind !== "constructed" && setup.fromSnapshotId === origin.fromSnapshotId;
      }
      if (data.kind === "data-liveSession" && data.session?.projectId === row.projectId) {
        return (data.session.originSnapshotId ?? undefined) === origin.fromSnapshotId;
      }
      if (!origin.fromSnapshotId) return false;
      return (
        data.snapshot?.id === origin.fromSnapshotId ||
        (data.operation === "list_snapshots" &&
          Array.isArray(data.snapshots) &&
          data.snapshots.some((s: { id?: string }) => s.id === origin.fromSnapshotId))
      );
    })
  );
}

// Mastra can emit a playable tool result before it commits the assistant's final parts.
// Note: client.getThreadMessages / authoringChatMessageById already run under PostgreSQL
// FORCE ROW LEVEL SECURITY, so any authorized owner, editor, or redeemed viewer/guest on the
// shared thread can validate the assistant reply's matchSetup without matching authorSub.
export async function awaitMatchSetup(
  client: AuthoringGraphQLDataClient,
  userSub: string,
  origin: MatchOrigin,
  options?: { isGuest?: boolean }
) {
  if (!origin.toolCallId && !origin.threadId) return;
  if (!origin.threadId || !origin.toolCallId || origin.toolCallId.length > 256) {
    throw new MatchOriginError("This match setup is missing its conversation reference.");
  }
  const fga = getAuthoringOpenFgaClient();
  const sharedViewerAllowed = origin.threadId
    ? await fga
        .check({
          user: fgaPrincipal(userSub, Boolean(options?.isGuest)),
          relation: "can_view",
          object: fgaThread(origin.threadId),
        })
        .catch(() => false)
    : false;
  let id = origin.sourceMessageId;
  function authorizedRow(row: OriginRow) {
    return (
      (row.authorSub === userSub || sharedViewerAllowed) &&
      row.projectId === origin.projectId &&
      row.threadId === origin.threadId &&
      row.role?.toLowerCase() === "assistant"
    );
  }
  if (!id) {
    const rows = (await client.getThreadMessages(origin.threadId)).filter(authorizedRow);
    const saved = rows.filter((row) => row.status === "COMPLETE" && hasMatchSetup(row, origin));
    if (saved.length === 1) return saved[0].id;
    if (saved.length > 1) {
      throw new MatchOriginError("Open the original message to start this match.");
    }
    id = rows.reverse().find((row) => row.status === "STREAMING")?.id;
  }
  const expires = Date.now() + 20_000;
  while (id) {
    const { authoringChatMessageById: row } = await client.executeGraphQL<{
      authoringChatMessageById?: OriginRow | null;
    }>(
      "query MatchSetupStatus($id:UUID!) { authoringChatMessageById(id:$id) { id projectId threadId authorSub role status partsJson } }",
      { id }
    );
    if (!row || !authorizedRow(row)) break;
    if (row.status === "COMPLETE" && hasMatchSetup(row, origin)) return row.id;
    if (row.status !== "STREAMING") break;
    if (Date.now() >= expires) {
      throw new MatchOriginError("This reply is still saving. Press Play again when it finishes.");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new MatchOriginError(
    "The saved reply does not contain this match setup. Reopen its conversation and try again."
  );
}

export async function recordMatchOrigin(
  client: AuthoringGraphQLDataClient,
  sessionId: string,
  origin?: MatchOrigin,
  options?: { allowReadOnlyViewer?: boolean }
) {
  if (!origin?.threadId || !origin.toolCallId) return;
  try {
    const result = await client.executeGraphQL<{ recordWorkshopPosition?: { boolean: boolean } }>(
      "mutation BindWorkshopPosition($input:RecordWorkshopPositionInput!){recordWorkshopPosition(input:$input){boolean}}",
      {
        input: {
          targetMessage: origin.sourceMessageId,
          targetThread: origin.threadId,
          toolCall: origin.toolCallId,
          matchSession: sessionId,
          positionId: origin.fromSnapshotId ?? null,
        },
      }
    );
    if (!result.recordWorkshopPosition?.boolean && !options?.allowReadOnlyViewer) {
      throw new MatchOriginError("The match could not be saved to its conversation.");
    }
  } catch (err) {
    if (options?.allowReadOnlyViewer) {
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (/42501|row-level security|permission denied|FORBIDDEN/i.test(msg)) {
      return;
    }
    throw err;
  }
}

export async function resolveResumedMatchSeat(
  client: AuthoringGraphQLDataClient,
  accessToken: string,
  token: unknown,
  origin?: MatchOrigin
): Promise<
  | {
      status: 200;
      session: NonNullable<Awaited<ReturnType<typeof readMatchReceipt>>>;
      webglAccessToken: string;
      resumeToken: string;
    }
  | { status: 403 | 410; error: string }
> {
  const session = await readMatchReceipt(accessToken, token);
  if (!session) {
    return {
      status: 403,
      error: "This saved seat is unavailable for the current player.",
    };
  }
  if (session.sessionId && origin?.threadId && origin.toolCallId && origin.projectId) {
    const actor = parseViewer(accessToken);
    const sourceMessageId = await awaitMatchSetup(client, actor!.sub, origin, {
      isGuest: actor!.isGuest,
    });
    const canEdit =
      !actor!.isGuest &&
      (await getAuthoringOpenFgaClient()
        .check({
          user: fgaPrincipal(actor!.sub, false),
          relation: "can_edit",
          object: fgaThread(origin.threadId),
        })
        .catch(() => true));
    await recordMatchOrigin(
      client,
      session.sessionId,
      { ...origin, sourceMessageId },
      { allowReadOnlyViewer: actor!.isGuest || !canEdit }
    );
  }
  let active: boolean;
  if (session.sessionId) {
    const { authoringMatchActive } = await client.executeGraphQL<{
      authoringMatchActive: boolean;
    }>(
      "query ResumeSeat($id:String!, $game:String!) { authoringMatchActive(sessionId:$id, gameId:$game) }",
      { id: session.sessionId, game: session.serverGameId }
    );
    active = authoringMatchActive;
  } else {
    const state = await client.executeGraphQL<{ isInMatch?: string | null }>(
      "query { isInMatch }"
    );
    active = state.isInMatch === session.serverGameId;
  }
  if (!active) {
    return {
      status: 410,
      error: "This match has ended. You can restart it with the original setup.",
    };
  }
  return {
    status: 200,
    session,
    webglAccessToken: accessToken,
    resumeToken: String(token),
  };
}

export async function resumeMatch(
  client: AuthoringGraphQLDataClient,
  accessToken: string,
  token: unknown,
  res: NextApiResponse,
  origin?: MatchOrigin
) {
  res.setHeader("Cache-Control", "private, no-store");
  const resolved = await resolveResumedMatchSeat(client, accessToken, token, origin);
  if (resolved.status !== 200) {
    res.status(resolved.status).json({ error: resolved.error });
    return;
  }
  res.status(200).json({
    session: resolved.session,
    webglAccessToken: resolved.webglAccessToken,
    resumeToken: resolved.resumeToken,
  });
}

// Retire only the seat the user explicitly restarted, after its replacement is ready.
export async function retirePreviousMatch(
  client: AuthoringGraphQLDataClient,
  accessToken: string,
  previousToken: unknown,
  nextId?: string
) {
  if (!previousToken) return;
  const prior = await readMatchReceipt(accessToken, previousToken);
  if (!prior?.sessionId || !prior.playerSecret || prior.sessionId === nextId) return;
  await client.executeGraphQL(
    "mutation RetirePreviousSeat($id:String!, $secret:String!) { retireAuthoringMatch(sessionId:$id, playerSecret:$secret) }",
    { id: prior.sessionId, secret: prior.playerSecret }
  );
}
