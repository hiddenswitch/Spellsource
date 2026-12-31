/** @jest-environment node */
import { generateKeyPairSync, randomUUID, sign as cryptoSign } from "node:crypto";
import http from "node:http";
import type { NextApiRequest, NextApiResponse } from "next";
import nextAuthHandler, {
  buildNextAuthOptions,
  ensureKeycloakGuestNextAuthSession,
  getSessionDirect,
  shouldUseSecureNextAuthCookies,
} from "../../pages/api/auth/[...nextauth]";

const rsaKeyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });

function mintSignedRs256Jwt(claims: {
  iss: string;
  sub: string;
  preferredUsername: string;
  ttlSeconds?: number;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: "kc-test-key" })
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: claims.iss,
      sub: claims.sub,
      preferred_username: claims.preferredUsername,
      aud: ["spellsource-web", "account"],
      iat: now,
      exp: now + (claims.ttlSeconds ?? 3600),
    })
  ).toString("base64url");
  const sig = cryptoSign(
    "RSA-SHA256",
    Buffer.from(`${header}.${payload}`, "utf8"),
    rsaKeyPair.privateKey
  ).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

function parseSetCookies(setCookieHeaders: string | string[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  const list = !setCookieHeaders
    ? []
    : Array.isArray(setCookieHeaders)
    ? setCookieHeaders
    : [setCookieHeaders];
  for (const raw of list) {
    const firstPart = raw.split(";")[0] ?? "";
    const eq = firstPart.indexOf("=");
    if (eq <= 0) continue;
    const name = firstPart.slice(0, eq).trim();
    const val = firstPart.slice(eq + 1).trim();
    if (!val || /Max-Age=0/i.test(raw)) {
      map.delete(name);
    } else {
      map.set(name, val);
    }
  }
  return map;
}

function cookieHeaderFromJar(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

describe("NextAuth Lifecycle, Cookie Hygiene & Keycloak Guest/OIDC Transitions", () => {
  const savedEnv = { ...process.env };
  let upstreamServer: http.Server;
  let upstreamPort = 0;
  let logoutHits = 0;
  let refreshHits = 0;
  let mintedGuestCount = 0;

  beforeAll(async () => {
    const publicJwk = rsaKeyPair.publicKey.export({ format: "jwk" }) as Record<string, unknown>;
    upstreamServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${upstreamPort}`);
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (url.pathname === "/graphql" && req.method === "POST") {
        mintedGuestCount += 1;
        const sub = `guest-sub-${mintedGuestCount}-${randomUUID().slice(0, 8)}`;
        const username = `guest_${Date.now()}_${mintedGuestCount}`;
        const token = mintSignedRs256Jwt({
          iss: `http://127.0.0.1:${upstreamPort}/realms/hiddenswitch`,
          sub,
          preferredUsername: username,
          ttlSeconds: 31_536_000,
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: {
              createAccount: {
                userEntity: { id: sub, username },
                accessToken: { token },
              },
            },
          })
        );
        return;
      }

      if (url.pathname === "/realms/hiddenswitch/.well-known/openid-configuration") {
        const base = `http://127.0.0.1:${upstreamPort}/realms/hiddenswitch`;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: base,
            authorization_endpoint: `${base}/protocol/openid-connect/auth`,
            token_endpoint: `${base}/protocol/openid-connect/token`,
            userinfo_endpoint: `${base}/protocol/openid-connect/userinfo`,
            end_session_endpoint: `${base}/protocol/openid-connect/logout`,
            jwks_uri: `${base}/protocol/openid-connect/certs`,
          })
        );
        return;
      }

      if (url.pathname === "/realms/hiddenswitch/protocol/openid-connect/certs") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            keys: [{ ...publicJwk, kid: "kc-test-key", use: "sig", alg: "RS256" }],
          })
        );
        return;
      }

      if (url.pathname === "/realms/hiddenswitch/protocol/openid-connect/token") {
        const params = new URLSearchParams(rawBody);
        if (params.get("grant_type") === "refresh_token") {
          if (params.get("refresh_token") === "expired-refresh-token") {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "invalid_grant" }));
            return;
          }
          refreshHits += 1;
          const refreshedAccess = mintSignedRs256Jwt({
            iss: `http://127.0.0.1:${upstreamPort}/realms/hiddenswitch`,
            sub: "alice-full-sub",
            preferredUsername: "alice",
            ttlSeconds: 600,
          });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: refreshedAccess,
              expires_in: 600,
              refresh_token: `rotated-refresh-${refreshHits}`,
              refresh_expires_in: 1800,
              id_token: "refreshed-id-token",
            })
          );
          return;
        }
      }

      if (url.pathname === "/realms/hiddenswitch/protocol/openid-connect/logout") {
        logoutHits += 1;
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      upstreamServer.listen(0, "127.0.0.1", () => {
        const addr = upstreamServer.address();
        upstreamPort = typeof addr === "object" && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterAll(async () => {
    process.env = savedEnv;
    await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
  });

  beforeEach(() => {
    logoutHits = 0;
    refreshHits = 0;
    mintedGuestCount = 0;
    process.env.NEXTAUTH_SECRET = "nextauth-lifecycle-integration-secret-32b";
    process.env.NEXTAUTH_URL = "http://127.0.0.1:3205";
    process.env.KEYCLOAK_URL = `http://127.0.0.1:${upstreamPort}`;
    process.env.KEYCLOAK_REALM = "hiddenswitch";
    process.env.KEYCLOAK_CLIENT_ID = "spellsource-web";
    process.env.KEYCLOAK_CLIENT_SECRET = "test-secret";
    process.env.GRAPHQL_HOST = `http://127.0.0.1:${upstreamPort}`;
  });

  it("sets valid PKCE cookie attributes across HTTP vs HTTPS so browsers never drop PKCE cookies", () => {
    process.env.NEXTAUTH_URL = "http://127.0.0.1:3205";
    expect(shouldUseSecureNextAuthCookies()).toBe(false);
    const httpOpts = buildNextAuthOptions();
    expect(httpOpts.useSecureCookies).toBe(false);
    expect(httpOpts.cookies?.pkceCodeVerifier?.name).toBe("next-auth.pkce.code_verifier");
    expect(httpOpts.cookies?.pkceCodeVerifier?.options.secure).toBe(false);
    expect(httpOpts.cookies?.pkceCodeVerifier?.options.sameSite).toBe("lax");

    process.env.NEXTAUTH_URL = "https://spellsource.com";
    expect(shouldUseSecureNextAuthCookies()).toBe(true);
    const httpsOpts = buildNextAuthOptions();
    expect(httpsOpts.useSecureCookies).toBe(true);
    expect(httpsOpts.cookies?.pkceCodeVerifier?.name).toBe("__Secure-next-auth.pkce.code_verifier");
    expect(httpsOpts.cookies?.pkceCodeVerifier?.options.secure).toBe(true);
    expect(httpsOpts.cookies?.pkceCodeVerifier?.options.sameSite).toBe("none");
  });

  it("completes real HTTP NextAuth CSRF -> keycloak-guest sign-in -> session read -> sign-out without leaking cookies", async () => {
    const webServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const nextauthMatch = url.pathname.match(/^\/api\/auth\/(.+)$/);
      if (!nextauthMatch) {
        res.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const ct = String(req.headers["content-type"] ?? "");
      const parsedBody = ct.includes("application/json")
        ? JSON.parse(rawBody || "{}")
        : ct.includes("application/x-www-form-urlencoded")
        ? Object.fromEntries(new URLSearchParams(rawBody).entries())
        : rawBody;

      const apiReq = Object.assign(req, {
        query: {
          ...Object.fromEntries(url.searchParams.entries()),
          nextauth: nextauthMatch[1].split("/"),
        },
        cookies: Object.fromEntries(
          String(req.headers.cookie ?? "")
            .split(";")
            .map((p) => p.trim())
            .filter(Boolean)
            .map((p) => {
              const i = p.indexOf("=");
              return [p.slice(0, i), decodeURIComponent(p.slice(i + 1))];
            })
        ),
        body: parsedBody,
      }) as unknown as NextApiRequest;

      const apiRes = Object.assign(res, {
        status(code: number) {
          res.statusCode = code;
          return apiRes;
        },
        json(payload: unknown) {
          if (!res.headersSent) res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(payload));
          return apiRes;
        },
        send(payload: unknown) {
          res.end(typeof payload === "string" ? payload : JSON.stringify(payload));
          return apiRes;
        },
        redirect(statusOrUrl: number | string, maybeUrl?: string) {
          const code = typeof statusOrUrl === "number" ? statusOrUrl : 302;
          const loc = typeof statusOrUrl === "number" ? maybeUrl! : statusOrUrl;
          res.writeHead(code, { Location: loc });
          res.end();
          return apiRes;
        },
      }) as unknown as NextApiResponse;

      await nextAuthHandler(apiReq, apiRes);
    });

    await new Promise<void>((resolve) => webServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = webServer.address();
    const webPort = typeof addr === "object" && addr ? addr.port : 0;
    process.env.NEXTAUTH_URL = `http://127.0.0.1:${webPort}`;

    try {
      const jar = new Map<string, string>();
      const mergeCookies = (res: Response) => {
        const setCookies =
          typeof (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === "function"
            ? (res.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
            : [res.headers.get("set-cookie") ?? ""].filter(Boolean);
        for (const [k, v] of parseSetCookies(setCookies)) {
          jar.set(k, v);
        }
        for (const raw of setCookies) {
          if (/Max-Age=0/i.test(raw)) {
            const name = raw.split("=")[0]?.trim();
            if (name) jar.delete(name);
          }
        }
      };

      // 1. Fetch CSRF token
      const csrfRes = await fetch(`http://127.0.0.1:${webPort}/api/auth/csrf`);
      mergeCookies(csrfRes);
      const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
      expect(csrfToken).toBeTruthy();

      // 2. Sign in via keycloak-guest CredentialsProvider (exact browser signIn("keycloak-guest", { redirect: false }) flow)
      const signInRes = await fetch(
        `http://127.0.0.1:${webPort}/api/auth/callback/keycloak-guest`,
        {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            cookie: cookieHeaderFromJar(jar),
          },
          body: new URLSearchParams({
            csrfToken,
            decks: "false",
            json: "true",
          }).toString(),
          redirect: "manual",
        }
      );
      mergeCookies(signInRes);
      expect(jar.has("next-auth.session-token")).toBe(true);

      // 3. Read session twice in a row — subject MUST remain completely stable across calls!
      const sessRes1 = await fetch(`http://127.0.0.1:${webPort}/api/auth/session`, {
        headers: { cookie: cookieHeaderFromJar(jar) },
      });
      const sess1 = (await sessRes1.json()) as {
        token?: { sub?: string; isGuest?: boolean; accessToken?: string; error?: string };
      };
      expect(sess1.token?.isGuest).toBe(true);
      expect(sess1.token?.error).toBeUndefined();
      expect(sess1.token?.sub).toMatch(/^guest-sub-1-/);

      const sessRes2 = await fetch(`http://127.0.0.1:${webPort}/api/auth/session`, {
        headers: { cookie: cookieHeaderFromJar(jar) },
      });
      const sess2 = (await sessRes2.json()) as typeof sess1;
      expect(sess2.token?.sub).toBe(sess1.token?.sub);
      expect(mintedGuestCount).toBe(1);

      // 4. Sign out guest -> must clear session cookie and NOT call Keycloak OIDC /logout
      const signOutRes = await fetch(`http://127.0.0.1:${webPort}/api/auth/signout`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: cookieHeaderFromJar(jar),
        },
        body: new URLSearchParams({ csrfToken, json: "true" }).toString(),
      });
      mergeCookies(signOutRes);
      expect(logoutHits).toBe(0);

      const afterSignOut = (await (
        await fetch(`http://127.0.0.1:${webPort}/api/auth/session`, {
          headers: { cookie: cookieHeaderFromJar(jar) },
        })
      ).json()) as Record<string, unknown>;
      expect(Object.keys(afterSignOut)).toHaveLength(0);
    } finally {
      await new Promise<void>((resolve) => webServer.close(() => resolve()));
    }
  });

  it("cleanly upgrades a guest session to a full Keycloak OIDC user, recovers from RefreshAccessTokenError, and refreshes expiring OIDC tokens", async () => {
    const opts = buildNextAuthOptions();
    const jwtCb = opts.callbacks!.jwt!;

    // 1. Start with an expired, errored full-user token in the browser cookie
    const poisonedExpiredToken = {
      sub: "stale-user",
      name: "Stale User",
      email: "stale@example.com",
      idToken: "stale-id-token",
      refreshToken: "expired-refresh-token",
      refreshTokenExpires: Date.now() - 10_000,
      accessToken: "stale-access",
      accessTokenExpires: Date.now() - 10_000,
      isGuest: false,
      error: "RefreshAccessTokenError",
    };

    // 2. User opens a public share link and signs in via keycloak-guest -> must wipe `error`, `refreshToken`, `idToken`, `email`!
    const guestAccess = mintSignedRs256Jwt({
      iss: `http://127.0.0.1:${upstreamPort}/realms/hiddenswitch`,
      sub: "guest-clean-sub",
      preferredUsername: "guest_1798677000000",
      ttlSeconds: 31_536_000,
    });
    const guestJwt = await jwtCb({
      token: poisonedExpiredToken,
      user: {
        id: "guest-clean-sub",
        name: "guest_1798677000000",
        accessToken: guestAccess,
        accessTokenExpires: Date.now() + 31_536_000_000,
      } as never,
      account: { provider: "keycloak-guest", type: "credentials", providerAccountId: "guest-clean-sub" },
    });
    expect(guestJwt.sub).toBe("guest-clean-sub");
    expect(guestJwt.isGuest).toBe(true);
    expect(guestJwt.error).toBeUndefined();
    expect(guestJwt.refreshToken).toBeUndefined();
    expect(guestJwt.idToken).toBeUndefined();
    expect(guestJwt.email).toBeUndefined();

    // Subsequent session check on guestJwt keeps exact `sub` and does not trigger refreshAccessToken
    const subsequentGuestJwt = await jwtCb({ token: guestJwt } as never);
    expect(subsequentGuestJwt.sub).toBe("guest-clean-sub");
    expect(subsequentGuestJwt.error).toBeUndefined();

    // 3. Same browser clicks "Sign in" and completes Keycloak OIDC callback -> must upgrade cleanly (`isGuest: false`)!
    const aliceAccess = mintSignedRs256Jwt({
      iss: `http://127.0.0.1:${upstreamPort}/realms/hiddenswitch`,
      sub: "alice-full-sub",
      preferredUsername: "alice",
      ttlSeconds: 30, // < 60s so next read tests automatic OIDC token refresh!
    });
    const upgradedOidcJwt = await jwtCb({
      token: subsequentGuestJwt,
      user: { id: "alice-full-sub", name: "Alice Designer", email: "alice@spellsource.com" },
      account: {
        provider: "keycloak",
        type: "oauth",
        providerAccountId: "alice-full-sub",
        access_token: aliceAccess,
        refresh_token: "valid-refresh-token",
        id_token: "alice-id-token",
        expires_at: Math.floor(Date.now() / 1000) + 30,
        refresh_expires_in: 1800,
      },
    });
    expect(upgradedOidcJwt.sub).toBe("alice-full-sub");
    expect(upgradedOidcJwt.isGuest).toBe(false);
    expect(upgradedOidcJwt.error).toBeUndefined();
    expect(upgradedOidcJwt.email).toBe("alice@spellsource.com");

    // 4. Next session read sees <60s left on OIDC token -> refreshes via Keycloak /token endpoint!
    const refreshedOidcJwt = await jwtCb({ token: upgradedOidcJwt } as never);
    expect(refreshHits).toBe(1);
    expect(refreshedOidcJwt.sub).toBe("alice-full-sub");
    expect(refreshedOidcJwt.isGuest).toBe(false);
    expect(refreshedOidcJwt.error).toBeUndefined();
    expect(refreshedOidcJwt.refreshToken).toBe("rotated-refresh-1");
    expect((refreshedOidcJwt.accessTokenExpires ?? 0) - Date.now()).toBeGreaterThan(500_000);

    // 5. When RefreshAccessTokenError is present, session callback omits the dead accessToken so client never sends it
    const sessionCb = opts.callbacks!.session!;
    const erroredSession = (await sessionCb({
      session: { expires: "2099-01-01T00:00:00.000Z" },
      token: poisonedExpiredToken,
    } as never)) as {
      token?: {
        sub?: string;
        error?: string;
        accessToken?: string;
        accessTokenExpires?: number;
      };
    };
    expect(erroredSession.token?.sub).toBe("stale-user");
    expect(erroredSession.token?.error).toBe("RefreshAccessTokenError");
    expect(erroredSession.token?.accessToken).toBeUndefined();
    expect(erroredSession.token?.accessTokenExpires).toBeUndefined();
  });

  it("ensureKeycloakGuestNextAuthSession writes a cookie readable by getSessionDirect even when NODE_ENV=production over HTTP and preserves prior Set-Cookie headers", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.NEXTAUTH_URL = "http://127.0.0.1:3205";
    try {
      const headers = new Map<string, string | string[]>();
      headers.set("set-cookie", "other-cookie=keep-me; Path=/");
      const res = {
        getHeader: (k: string) => headers.get(k.toLowerCase()),
        setHeader: (k: string, v: string | string[]) => headers.set(k.toLowerCase(), v),
      } as unknown as NextApiResponse;
      const req = { headers: {}, cookies: {} } as unknown as NextApiRequest;

      const minted = await ensureKeycloakGuestNextAuthSession(req, res, {
        executeGraphQL: async () => ({
          createAccount: {
            userEntity: { id: "guest-http-prod", username: "guest_1798677111111" },
            accessToken: {
              token: mintSignedRs256Jwt({
                iss: `http://127.0.0.1:${upstreamPort}/realms/hiddenswitch`,
                sub: "guest-http-prod",
                preferredUsername: "guest_1798677111111",
                ttlSeconds: 3600,
              }),
            },
          },
        }),
      } as never);

      expect(minted?.userSub).toBe("guest-http-prod");
      expect(minted?.isGuest).toBe(true);
      const setCookies = headers.get("set-cookie") as string[];
      expect(Array.isArray(setCookies)).toBe(true);
      expect(setCookies).toHaveLength(2);
      expect(setCookies[0]).toContain("other-cookie=keep-me");
      expect(setCookies[1]).toMatch(/^next-auth\.session-token=/);
      expect(setCookies[1]).not.toContain("; Secure");

      const jar = parseSetCookies(setCookies);
      const followUpReq = {
        headers: { cookie: cookieHeaderFromJar(jar) },
        cookies: Object.fromEntries(jar.entries()),
      } as unknown as NextApiRequest;
      const restored = await getSessionDirect(followUpReq);
      expect(restored?.token?.sub).toBe("guest-http-prod");
      expect(restored?.token?.isGuest).toBe(true);
      expect(restored?.token?.error).toBeUndefined();
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }
  });
});
