import { decode, encode } from "next-auth/jwt";
import type { NextApiResponse } from "next";
import type { AuthoringGraphQLDataClient } from "./graphql-data-client";

type Seat = {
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
    purpose: "authoring-match", sub, serverGameId: String(gameId),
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
    playerKey: typeof receipt.playerKey === "string" ? receipt.playerKey : undefined,
    playerSecret: typeof receipt.playerSecret === "string" ? receipt.playerSecret : undefined,
  };
}

export async function resumeMatch(client: AuthoringGraphQLDataClient, accessToken: string, token: unknown, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const session = await readMatchReceipt(accessToken, token);
  if (!session) {
    res.status(403).json({error: "This saved seat is unavailable for the current player."});
    return;
  }
  const state = await client.executeGraphQL<{isInMatch?: string | null}>("query { isInMatch }");
  if (state.isInMatch !== session.serverGameId) {
    res.status(410).json({error: "This match has ended. You can restart it with the original setup."});
    return;
  }
  res.status(200).json({session, webglAccessToken: accessToken, resumeToken: token});
}
