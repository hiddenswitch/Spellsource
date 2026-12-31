/**
 * @jest-environment node
 */
import { graphql } from "graphql";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { NextApiRequest, NextApiResponse } from "next";
import WebSocket, { WebSocketServer } from "ws";
import {
  ensureKeycloakGuestNextAuthSession,
  getSessionDirect,
} from "../../pages/api/auth/[...nextauth]";
import { sealBespritedWidgetGrant } from "../../server/authoring/besprited-widget-grants";
import { ensureBespritedWsUpgradeAttached } from "../../server/authoring/besprited-ws-proxy";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import {
  createAuthoringAgentGraphQLSchema,
  defaultAuthFromRequest,
} from "../../server/authoring/graphql-subgraph";
import { matchCredentials } from "../../server/authoring/match-receipt";
import {
  InMemoryOpenFgaClient,
  fgaGuest,
  fgaInvite,
  fgaMatchSession,
  fgaUser,
  setAuthoringOpenFgaClientForTests,
} from "../../server/authoring/openfga-client";
import {
  AuthoringSharingService,
  setAuthoringSharingServiceForTests,
} from "../../server/authoring/sharing-service";
import { getServerConfig } from "../../server/config";
import {
  setKeycloakJwksForTests,
  verifyKeycloakExchangedJwt,
} from "../../server/keycloak-token-exchange";

function makeFakeJwt(claims: Record<string, unknown>): string {
  const hdr = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${hdr}.${body}.sig`;
}

function makeMockApiRes() {
  const headers: Record<string, string | string[]> = {};
  let statusCode = 200;
  let jsonBody: unknown;
  let ended = false;
  const res = {
    setHeader: jest.fn((k: string, v: string | string[]) => {
      headers[k] = v;
      return res;
    }),
    getHeader: jest.fn((k: string) => headers[k]),
    status: jest.fn((code: number) => {
      statusCode = code;
      return res;
    }),
    json: jest.fn((payload: unknown) => {
      jsonBody = payload;
      ended = true;
      return res;
    }),
    end: jest.fn(() => {
      ended = true;
      return res;
    }),
  } as unknown as NextApiResponse;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => jsonBody as Record<string, unknown>,
    getHeaders: () => headers,
    isEnded: () => ended,
  };
}

describe("Single-Issuer Keycloak + OpenFGA Phase 2 & Phase 3 Integration", () => {
  const savedSecret = process.env.NEXTAUTH_SECRET;
  const savedAllowDev = process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH;
  const savedJwksUrl = process.env.KEYCLOAK_JWKS_URL;

  beforeEach(() => {
    process.env.NEXTAUTH_SECRET = "single-issuer-nextauth-session-secret-0123456789";
    process.env.NEXTAUTH_URL = "http://127.0.0.1:3000";
    process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH = "true";
    const fga = new InMemoryOpenFgaClient();
    setAuthoringOpenFgaClientForTests(fga);
    setAuthoringSharingServiceForTests(new AuthoringSharingService(fga));
    setKeycloakJwksForTests(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    setAuthoringOpenFgaClientForTests(null);
    setAuthoringSharingServiceForTests(null);
    setKeycloakJwksForTests(null);
    if (savedSecret === undefined) delete process.env.NEXTAUTH_SECRET;
    else process.env.NEXTAUTH_SECRET = savedSecret;
    if (savedAllowDev === undefined) delete process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH;
    else process.env.AUTHORING_ALLOW_INSECURE_DEV_AUTH = savedAllowDev;
    if (savedJwksUrl === undefined) delete process.env.KEYCLOAK_JWKS_URL;
    else process.env.KEYCLOAK_JWKS_URL = savedJwksUrl;
  });

  test("Phase 2: invite_opponent, join_opponent, resume_match, and play_snapshot use OpenFGA invite:<uuid> + match_session:<id> and standard NextAuth Keycloak Guest JWTs (zero ad-hoc JWEs or custom cookies)", async () => {
    const fga = new InMemoryOpenFgaClient();
    setAuthoringOpenFgaClientForTests(fga);
    setAuthoringSharingServiceForTests(new AuthoringSharingService(fga));

    const nowSec = Math.floor(Date.now() / 1000);
    const hostJwt = makeFakeJwt({
      sub: "host-user-1",
      preferred_username: "alice_host",
      exp: nowSec + 3600,
    });
    const mintedGuestJwt = makeFakeJwt({
      sub: "kc-guest-opponent-77",
      preferred_username: "guest_1798672999",
      exp: nowSec + 3600,
    });

    const gqlSpy = jest
      .spyOn(AuthoringGraphQLDataClient.prototype, "executeGraphQL")
      .mockImplementation(async (query: string) => {
        if (query.includes("InviteOpponent")) {
          return { inviteAuthoringOpponent: "server-opponent-ticket-1" } as never;
        }
        if (query.includes("CreateKeycloakGuestSession")) {
          return {
            createAccount: {
              userEntity: { id: "kc-guest-opponent-77", username: "guest_1798672999" },
              accessToken: { token: mintedGuestJwt },
            },
          } as never;
        }
        if (query.includes("JoinOpponent")) {
          return {
            joinAuthoringOpponent: {
              sessionId: "sess-live-1",
              gameId: "game-live-1",
              playerKey: "authoring-opponent-sess-live-1",
              playerSecret: "opp-secret-1",
            },
          } as never;
        }
        if (query.includes("authoringMatchActive")) {
          return { authoringMatchActive: true } as never;
        }
        throw new Error(`Unexpected GraphQL query in test: ${query}`);
      });

    // 1. Host holds seat 0 receipt -> OpenFGA grants can_control_seat0 ONLY to user:host-user-1
    const hostCreds = await matchCredentials(hostJwt, {
      sessionId: "sess-live-1",
      gameId: "game-live-1",
      playerKey: "authoring-host-sess-live-1",
      playerSecret: "host-secret-1",
    });
    expect(hostCreds.resumeToken).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(
      await fga.check({
        user: fgaUser("host-user-1"),
        relation: "can_control_seat0",
        object: fgaMatchSession("game-live-1"),
      })
    ).toBe(true);
    expect(
      await fga.check({
        user: fgaGuest("kc-guest-opponent-77"),
        relation: "can_control_seat0",
        object: fgaMatchSession("game-live-1"),
      })
    ).toBe(false);

    const schema = createAuthoringAgentGraphQLSchema();
    const runSharePlayGql = async (
      operation: string,
      payload: Record<string, unknown>,
      reqLike: { headers: Record<string, string>; cookies: Record<string, string> }
    ) => {
      const auth = await defaultAuthFromRequest(reqLike as never);
      const out = await graphql({
        schema,
        source:
          "mutation SharePlay($op: String!, $payloadJson: String!) { mutateAuthoringSharePlay(operation: $op, payloadJson: $payloadJson) }",
        variableValues: { op: operation, payloadJson: JSON.stringify(payload) },
        contextValue: { auth },
      });
      expect(out.errors).toBeUndefined();
      return JSON.parse(String(out.data?.mutateAuthoringSharePlay)) as Record<string, unknown>;
    };

    // 2. Host creates opponent invite -> returns an OpenFGA invite:<uuid> resource ID (NOT a JWE token!)
    const inviteBody = await runSharePlayGql(
      "invite_opponent",
      { projectId: "proj-match-1", resumeToken: hostCreds.resumeToken },
      { headers: { authorization: `Bearer ${hostJwt}` }, cookies: {} }
    );
    expect(inviteBody.status).toBe(200);
    const inviteUuid = String(inviteBody.token);
    expect(inviteUuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(
      await fga.check({
        user: "guest:*",
        relation: "can_redeem_guest",
        object: fgaInvite(inviteUuid),
      })
    ).toBe(true);

    // 3. Inspecting the assigned opponent invite does NOT mint a Keycloak guest account yet
    const inspectBody = await runSharePlayGql(
      "join_opponent",
      { token: inviteUuid, inspect: true },
      { headers: {}, cookies: {} }
    );
    expect(inspectBody.status).toBe(200);
    expect(inspectBody.mode).toBe("assigned");
    expect(
      gqlSpy.mock.calls.some(([q]) => String(q).includes("CreateKeycloakGuestSession"))
    ).toBe(false);

    // 4. Incognito opponent clicks "Join match" -> NextAuth keycloak-guest mints Keycloak Guest RS256 JWT
    //    into standard NextAuth session cookie (NO spellsource-invited-player / spellsource-play-guest cookies!),
    //    then mutateAuthoringSharePlay redeems invite:<uuid> in OpenFGA and obtains seat-1 credentials
    const cookieOut = makeMockApiRes();
    const anonGqlClient = new AuthoringGraphQLDataClient(
      { userSub: "", accessToken: "" },
      { allowAnonymous: true }
    );
    const guestSession = await ensureKeycloakGuestNextAuthSession(
      { headers: {}, cookies: {} } as unknown as NextApiRequest,
      cookieOut.res,
      anonGqlClient,
      { allowCreate: true, decks: true }
    );
    expect(guestSession?.accessToken).toBe(mintedGuestJwt);
    const setCookieHeader = String(cookieOut.getHeaders()["Set-Cookie"] ?? "");
    expect(setCookieHeader).toContain("next-auth.session-token=");
    expect(setCookieHeader).not.toContain("spellsource-invited-player");
    expect(setCookieHeader).not.toContain("spellsource-play-guest");

    // Verify NextAuth getSessionDirect reads the newly set standard NextAuth guest cookie natively!
    const cookiePair = setCookieHeader.split(";")[0];
    const eqIdx = cookiePair.indexOf("=");
    const cookieName = cookiePair.slice(0, eqIdx);
    const cookieVal = cookiePair.slice(eqIdx + 1);
    const parsedSession = await getSessionDirect({
      headers: { cookie: `${cookieName}=${cookieVal}` },
      cookies: { [cookieName]: cookieVal },
    } as unknown as NextApiRequest);
    expect(parsedSession?.token?.sub).toBe("kc-guest-opponent-77");
    expect(parsedSession?.token?.isGuest).toBe(true);
    expect(parsedSession?.token?.accessToken).toBe(mintedGuestJwt);

    const joinBody = await runSharePlayGql(
      "join_opponent",
      { token: inviteUuid },
      {
        headers: { cookie: `${cookieName}=${cookieVal}` },
        cookies: { [cookieName]: cookieVal },
      }
    );
    expect(joinBody.status).toBe(200);
    expect(joinBody.webglAccessToken).toBe(mintedGuestJwt);

    // Verify OpenFGA grants guest opponent seat 1 (`can_control_seat1`) and NEVER seat 0 (`can_control_seat0`)
    expect(
      await fga.check({
        user: fgaGuest("kc-guest-opponent-77"),
        relation: "can_control_seat1",
        object: fgaMatchSession("sess-live-1"),
      })
    ).toBe(true);
    expect(
      await fga.check({
        user: fgaGuest("kc-guest-opponent-77"),
        relation: "can_control_seat0",
        object: fgaMatchSession("sess-live-1"),
      })
    ).toBe(false);

    // 5. Guest opponent reloads `/game` -> resumes seat 1 using standard NextAuth cookie!
    const opponentResumeToken = String(joinBody.resumeToken);
    const resumeBody = await runSharePlayGql(
      "resume_match",
      { opponent: true, resumeToken: opponentResumeToken },
      {
        headers: { cookie: `${cookieName}=${cookieVal}` },
        cookies: { [cookieName]: cookieVal },
      }
    );
    expect(resumeBody.status).toBe(200);
    expect(resumeBody.webglAccessToken).toBe(mintedGuestJwt);

    // 6. A different user trying to resume the guest's seat receipt gets 403!
    const hijackerJwt = makeFakeJwt({
      sub: "intruder-user-99",
      preferred_username: "mallory",
      exp: nowSec + 3600,
    });
    const hijackBody = await runSharePlayGql(
      "resume_match",
      { opponent: true, resumeToken: opponentResumeToken },
      { headers: { authorization: `Bearer ${hijackerJwt}` }, cookies: {} }
    );
    expect(hijackBody.status).toBe(403);

    // 7. Snapshot playtest (`play_snapshot`) reuses the same NextAuth Keycloak Guest session
    jest
      .spyOn(AuthoringGraphQLDataClient.prototype, "startSharedSnapshotMatch")
      .mockResolvedValueOnce({
        sessionId: "snap-sess-1",
        gameId: "snap-game-1",
        playerKey: "authoring-guest-snap-sess-1",
        playerSecret: "snap-secret-1",
        activeRevisionId: "rev-1",
        turnNumber: 1,
        activePlayerId: 0,
        gameOver: null,
      } as never);
    const snapInviteUuid = "11111111-2222-4333-8444-555555555555";
    const snapBody = await runSharePlayGql(
      "play_snapshot",
      { token: snapInviteUuid, webgl: true },
      {
        headers: { cookie: `${cookieName}=${cookieVal}` },
        cookies: { [cookieName]: cookieVal },
      }
    );
    expect(snapBody.status).toBe(200);
    expect(snapBody.webglAccessToken).toBe(mintedGuestJwt);
  });

  test("Phase 3: live HTTP Keycloak JWKS endpoint + RS256 verification on Besprited WebSocket upgrade (accepts valid aud=besprited JWT; rejects expired, wrong-aud, tampered, and wrong-sub JWTs)", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const publicJwk = publicKey.export({ format: "jwk" });
    const kid = "kc-live-jwks-kid-1";

    // Start a real local HTTP JWKS server simulating Keycloak `/protocol/openid-connect/certs`
    const jwksServer = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          keys: [{ ...publicJwk, kid, kty: "RSA", use: "sig", alg: "RS256" }],
        })
      );
    });
    await new Promise<void>((resolve) => jwksServer.listen(0, "127.0.0.1", () => resolve()));
    const jwksPort = (jwksServer.address() as AddressInfo).port;
    process.env.KEYCLOAK_JWKS_URL = `http://127.0.0.1:${jwksPort}/certs`;

    // Start a mock upstream Besprited WS server
    const upstreamWss = new WebSocketServer({
      noServer: true,
      handleProtocols: (protocols) => (protocols.has("besprited.v1") ? "besprited.v1" : false),
    });
    const upstreamServer = http.createServer();
    upstreamServer.on("upgrade", (req, socket, head) => {
      upstreamWss.handleUpgrade(req, socket, head, (ws) => {
        ws.on("message", (msg) => {
          ws.send(JSON.stringify({ type: "echo", received: msg.toString() }));
        });
      });
    });
    await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", () => resolve()));
    const upstreamPort = (upstreamServer.address() as AddressInfo).port;

    // Seal a Besprited widget grant owned by `designer-sub-1`
    const sealed = await sealBespritedWidgetGrant({
      userSub: "designer-sub-1",
      projectId: "proj-besprited-1",
      backendOrigin: `http://127.0.0.1:${upstreamPort}`,
      document: "doc-sprite-1",
      token: "pod-internal-doc-tok",
      name: "spark.aseprite",
      filePath: "/workspace/artifacts/spark.aseprite",
      readOnly: false,
      isKubernetesSandbox: false,
    });

    const proxyServer = http.createServer((_req, res) => res.end("ok"));
    ensureBespritedWsUpgradeAttached(proxyServer);
    await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", () => resolve()));
    const proxyPort = (proxyServer.address() as AddressInfo).port;

    const signRs256 = (claims: Record<string, unknown>, keyId = kid) => {
      const hdr = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: keyId })).toString(
        "base64url"
      );
      const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
      const sig = cryptoSign("RSA-SHA256", Buffer.from(`${hdr}.${payload}`), privateKey).toString(
        "base64url"
      );
      return `${hdr}.${payload}.${sig}`;
    };

    const issuer = getServerConfig().auth.issuer;
    const nowSec = Math.floor(Date.now() / 1000);

    const validJwt = signRs256({
      iss: issuer,
      sub: "designer-sub-1",
      aud: ["besprited", "account"],
      exp: nowSec + 600,
    });
    const expiredJwt = signRs256({
      iss: issuer,
      sub: "designer-sub-1",
      aud: "besprited",
      exp: nowSec - 10,
    });
    const wrongAudJwt = signRs256({
      iss: issuer,
      sub: "designer-sub-1",
      aud: "comfyui",
      exp: nowSec + 600,
    });
    const wrongIssuerJwt = signRs256({
      iss: "https://evil-issuer.example/realms/fake",
      sub: "designer-sub-1",
      aud: "besprited",
      exp: nowSec + 600,
    });
    const tamperedJwt = `${validJwt.slice(0, -6)}XXXXXX`;
    const otherUserJwt = signRs256({
      iss: issuer,
      sub: "intruder-sub-2",
      aud: "besprited",
      exp: nowSec + 600,
    });

    const attemptWsUpgrade = (jwt: string) =>
      new Promise<{ status: number; echo?: string }>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${proxyPort}/api/authoring/besprited-ws?session=${encodeURIComponent(
            sealed.widgetSessionId
          )}&access_token=${encodeURIComponent(jwt)}`,
          ["besprited.v1"]
        );
        ws.on("unexpected-response", (_req, res) => {
          resolve({ status: res.statusCode ?? 0 });
        });
        ws.on("open", () => {
          ws.send("ping-besprited");
        });
        ws.on("message", (raw) => {
          ws.close();
          resolve({ status: 101, echo: raw.toString() });
        });
        ws.on("error", (err) => {
          if (!/Unexpected server response/i.test(err.message)) reject(err);
        });
      });

    try {
      // Direct JWKS HTTP fetch + verification
      const verified = await verifyKeycloakExchangedJwt(validJwt, "besprited");
      expect(verified?.sub).toBe("designer-sub-1");

      // Negative checks on live WS proxy upgrade
      expect((await attemptWsUpgrade(expiredJwt)).status).toBe(401);
      expect((await attemptWsUpgrade(wrongAudJwt)).status).toBe(401);
      expect((await attemptWsUpgrade(wrongIssuerJwt)).status).toBe(401);
      expect((await attemptWsUpgrade(tamperedJwt)).status).toBe(401);
      expect((await attemptWsUpgrade(otherUserJwt)).status).toBe(404);

      // Positive check: valid RS256 Keycloak-exchanged JWT (`aud` includes "besprited") upgrades & tunnels frames!
      const okUpgrade = await attemptWsUpgrade(validJwt);
      expect(okUpgrade.status).toBe(101);
      expect(okUpgrade.echo).toContain("ping-besprited");
    } finally {
      for (const client of upstreamWss.clients) {
        client.terminate();
      }
      await Promise.all([
        new Promise<void>((r) => upstreamWss.close(() => r())),
        new Promise<void>((r) => proxyServer.close(() => r())),
        new Promise<void>((r) => upstreamServer.close(() => r())),
        new Promise<void>((r) => jwksServer.close(() => r())),
      ]);
    }
  });
});
