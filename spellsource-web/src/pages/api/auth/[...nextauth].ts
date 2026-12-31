import NextAuth, { getServerSession, NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import KeycloakProvider from "next-auth/providers/keycloak";
import { encode, JWT } from "next-auth/jwt";
import { getServerConfig } from "../../../server/config";
import { isGuestUsername } from "../../../server/authoring/openfga-client";
import type { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { NextApiRequest, NextApiResponse } from "next";

interface MintedKeycloakGuest {
  sub: string;
  username: string;
  accessToken: string;
  accessTokenExpires: number;
}

function parseJwtIdentity(accessToken: string): {
  sub?: string;
  username?: string;
  exp?: number;
} {
  const parts = accessToken.split(".");
  if (parts.length !== 3) return {};
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
      sub?: unknown;
      preferred_username?: unknown;
      exp?: unknown;
    };
    return {
      sub: typeof parsed.sub === "string" ? parsed.sub : undefined,
      username:
        typeof parsed.preferred_username === "string" ? parsed.preferred_username : undefined,
      exp: typeof parsed.exp === "number" ? parsed.exp : undefined,
    };
  } catch {
    return {};
  }
}

export function shouldUseSecureNextAuthCookies(
  env: Record<string, string | undefined> = process.env
): boolean {
  const cfg = getServerConfig();
  const nextAuthUrl = env.NEXTAUTH_URL ?? cfg.publicBaseUrl ?? "";
  return nextAuthUrl.startsWith("https://");
}

function appendSetCookieHeader(res: NextApiResponse, cookieValue: string): void {
  const existing = res.getHeader("Set-Cookie");
  if (!existing) {
    res.setHeader("Set-Cookie", cookieValue);
    return;
  }
  if (Array.isArray(existing)) {
    res.setHeader("Set-Cookie", [...existing.map(String), cookieValue]);
    return;
  }
  res.setHeader("Set-Cookie", [String(existing), cookieValue]);
}

export async function mintKeycloakGuestViaGraphQL(options?: {
  decks?: boolean;
  gqlClient?: Pick<AuthoringGraphQLDataClient, "executeGraphQL">;
}): Promise<MintedKeycloakGuest> {
  const decks = Boolean(options?.decks);
  const query = `mutation CreateKeycloakGuestSession($decks: Boolean!) {
    createAccount(input: { guest: true, decks: $decks, email: "", username: "", password: "" }) {
      userEntity { id username }
      accessToken { token }
    }
  }`;

  let result: {
    createAccount?: {
      userEntity?: { id?: string; username?: string };
      accessToken?: { token?: string };
    };
  };

  if (options?.gqlClient) {
    result = await options.gqlClient.executeGraphQL(query, { decks }, true);
  } else {
    const endpoint = `${getServerConfig().graphqlHost.replace(/\/+$/, "")}/graphql`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: { decks } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`Guest session provisioning failed (${response.status})`);
    }
    const json = (await response.json()) as {
      data?: typeof result;
      errors?: Array<{ message: string }>;
    };
    if (json.errors?.length || !json.data) {
      throw new Error(json.errors?.[0]?.message || "Guest session provisioning failed");
    }
    result = json.data;
  }

  const accessToken = result.createAccount?.accessToken?.token ?? "";
  if (!accessToken) {
    throw new Error("Keycloak did not issue a guest access token.");
  }
  const claims = parseJwtIdentity(accessToken);
  const sub = result.createAccount?.userEntity?.id || claims.sub || "";
  const username =
    result.createAccount?.userEntity?.username || claims.username || `Guest_${Date.now()}`;
  if (!sub) {
    throw new Error("Keycloak guest token is missing subject claim.");
  }
  const accessTokenExpires = claims.exp ? claims.exp * 1000 : Date.now() + 365 * 86_400_000;
  return { sub, username, accessToken, accessTokenExpires };
}

export function buildNextAuthOptions(): NextAuthOptions {
  const cfg = getServerConfig();
  const useSecureCookies = shouldUseSecureNextAuthCookies();

  return {
    secret: cfg.auth.sessionSecret,
    useSecureCookies,
    session: {
      strategy: "jwt",
    },
    providers: [
      KeycloakProvider({
        clientId: cfg.auth.clientId,
        clientSecret: cfg.auth.clientSecret,
        issuer: cfg.auth.issuer,
        checks: useSecureCookies ? "pkce" : ["pkce", "state"],
        authorization: {
          params: { scope: "openid profile email offline_access" },
        },
      }),
      CredentialsProvider({
        id: "keycloak-guest",
        name: "Spellsource Guest",
        credentials: {
          decks: { label: "Starter Decks", type: "text" },
        },
        authorize: async (credentials) => {
          const minted = await mintKeycloakGuestViaGraphQL({
            decks: credentials?.decks === "true" || credentials?.decks === "1",
          });
          return {
            id: minted.sub,
            name: minted.username,
            accessToken: minted.accessToken,
            accessTokenExpires: minted.accessTokenExpires,
            isGuest: true,
          };
        },
      }),
    ],
    cookies: {
      pkceCodeVerifier: {
        name: `${useSecureCookies ? "__Secure-" : ""}next-auth.pkce.code_verifier`,
        options: {
          httpOnly: true,
          sameSite: useSecureCookies ? "none" : "lax",
          path: "/",
          secure: useSecureCookies,
        },
      },
    },
    events: {
      signOut: async ({ token }) => {
        if (token.isGuest || !token.idToken) return;
        const { auth } = getServerConfig();
        await fetch(
          `${auth.issuer}/protocol/openid-connect/logout?client_id=${auth.clientId}&id_token_hint=${token.idToken}`
        ).catch(() => undefined);
      },
    },
    callbacks: {
      session: async ({ session, token }) => {
        if (token) {
          // Whitelist only client-necessary session fields; never expose long-lived
          // `refreshToken`, `idToken`, or raw `account` credentials via `/api/auth/session`.
          const hasRefreshError = token.error === "RefreshAccessTokenError";
          session.token = {
            sub: token.sub,
            name: token.name,
            email: token.email,
            picture: token.picture,
            accessToken: hasRefreshError ? undefined : token.accessToken,
            accessTokenExpires: hasRefreshError ? undefined : token.accessTokenExpires,
            isGuest: token.isGuest,
            ...(token.error ? { error: token.error } : {}),
            ...(token.user ? { user: token.user } : {}),
          };
        }
        return session;
      },
      jwt: async ({ token, user, account }) => {
        if (account?.provider === "keycloak-guest" && user) {
          const guestUser = user as unknown as {
            id: string;
            name: string;
            accessToken: string;
            accessTokenExpires: number;
          };
          // Return a clean JWT object so stale fields (error, refreshToken, idToken, email)
          // from any prior expired session cookie never contaminate a newly minted guest session.
          const guestJwt: JWT = {
            sub: guestUser.id,
            name: guestUser.name,
            accessToken: guestUser.accessToken,
            accessTokenExpires: guestUser.accessTokenExpires,
            isGuest: true,
            user: { id: guestUser.id, name: guestUser.name },
          };
          return guestJwt;
        }

        if (account && user) {
          const claims = account.access_token ? parseJwtIdentity(account.access_token) : {};
          const resolvedSub = claims.sub || user.id;
          const resolvedName = user.name || claims.username;
          const expiresAtMs =
            typeof account.expires_at === "number" && Number.isFinite(account.expires_at)
              ? account.expires_at * 1000
              : claims.exp
              ? claims.exp * 1000
              : Date.now() + 300_000;
          // Return a clean JWT object so upgrading from a guest session or recovering from a
          // prior RefreshAccessTokenError never retains `isGuest: true` or `error`.
          const oidcJwt: JWT = {
            sub: resolvedSub,
            name: resolvedName,
            email: user.email ?? undefined,
            picture: user.image ?? undefined,
            idToken: account.id_token,
            accessToken: account.access_token,
            refreshToken: account.refresh_token,
            accessTokenExpires: expiresAtMs,
            refreshTokenExpires: Date.now() + (account.refresh_expires_in ?? 1800) * 1000,
            sessionState: account.session_state,
            isGuest: isGuestUsername(claims.username ?? user.name),
            account,
            user,
          };
          return oidcJwt;
        }

        if (token.isGuest && !token.refreshToken) {
          // Keep the guest's `sub` immutable for the full validity of their Keycloak guest JWT
          // so redeemed OpenFGA `guest:<sub>` tuples, Postgres `authoring_thread_members`, and
          // match receipts stay bound to the exact subject.
          if (Date.now() >= (token.accessTokenExpires ?? 0)) {
            return {
              ...token,
              error: "RefreshAccessTokenError",
            };
          }
          return token;
        }

        const tokenExpiresIn = (token.accessTokenExpires ?? 0) - Date.now();
        // Refresh ahead of `_app.tsx`'s 2-minute SessionProvider poll so 5-minute
        // Keycloak access tokens never expire between browser session refreshes.
        if (tokenExpiresIn <= 1000 * 150) {
          return refreshAccessToken(token);
        }

        return token;
      },
    },
  };
}

export const NextOptions: NextAuthOptions = buildNextAuthOptions();

export default function nextAuthHandler(req: NextApiRequest, res: NextApiResponse) {
  return NextAuth(req, res, buildNextAuthOptions());
}

const emptyResponse = {
  getHeader: () => undefined,
  setHeader: () => {},
  setCookie: () => {},
} as unknown as NextApiResponse;

export const getSessionDirect = async (req: NextApiRequest) =>
  getServerSession(req, emptyResponse, buildNextAuthOptions());

/**
 * Ensures the caller holds an active NextAuth session backed by a real Keycloak RS256 JWT
 * (reusing an existing signed-in or guest NextAuth session, or provisioning a Keycloak guest
 * account and writing the standard NextAuth session cookie so `useSession()` and `getSessionDirect()`
 * share a single Keycloak-issued token with zero custom cookies).
 */
export async function ensureKeycloakGuestNextAuthSession(
  req: NextApiRequest,
  res: NextApiResponse,
  gqlClient: Pick<AuthoringGraphQLDataClient, "executeGraphQL">,
  options?: { allowCreate?: boolean; decks?: boolean }
): Promise<{ userSub: string; accessToken: string; isGuest: boolean } | null> {
  const existing = await getSessionDirect(req).catch(() => null);
  const existingToken = existing?.token?.error
    ? ""
    : ((existing?.token?.accessToken as string | undefined) ?? "");
  if (existing?.token?.sub && existingToken) {
    return {
      userSub: existing.token.sub,
      accessToken: existingToken,
      isGuest: Boolean(existing.token.isGuest),
    };
  }
  if (options?.allowCreate === false) {
    return null;
  }

  const minted = await mintKeycloakGuestViaGraphQL({
    decks: options?.decks,
    gqlClient,
  });
  const cfg = getServerConfig();
  const secret = cfg.auth.sessionSecret;
  if (secret) {
    const maxAge = Math.max(
      60,
      Math.min(30 * 86_400, Math.floor((minted.accessTokenExpires - Date.now()) / 1000))
    );
    const jwtPayload: JWT = {
      sub: minted.sub,
      name: minted.username,
      accessToken: minted.accessToken,
      accessTokenExpires: minted.accessTokenExpires,
      isGuest: true,
      user: { id: minted.sub, name: minted.username },
    };
    const encodedSession = await encode({ secret, maxAge, token: jwtPayload });
    const useSecureCookie = shouldUseSecureNextAuthCookies();
    const cookieName = `${useSecureCookie ? "__Secure-" : ""}next-auth.session-token`;
    appendSetCookieHeader(
      res,
      `${cookieName}=${encodedSession}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${
        useSecureCookie ? "; Secure" : ""
      }`
    );
  }
  return {
    userSub: minted.sub,
    accessToken: minted.accessToken,
    isGuest: true,
  };
}

const refreshAccessToken = async (token: JWT): Promise<JWT> => {
  try {
    if (!token.refreshToken || Date.now() > (token.refreshTokenExpires ?? 0)) {
      throw Error("Refresh token has expired");
    }
    const { auth } = getServerConfig();
    const details = {
      client_id: auth.clientId,
      client_secret: auth.clientSecret,
      grant_type: "refresh_token",
      refresh_token: token.refreshToken,
    };
    const body = Object.entries(details)
      .map(([key, value]) => encodeURIComponent(key) + "=" + encodeURIComponent(value!))
      .join("&");
    const url = `${auth.issuer}/protocol/openid-connect/token`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      },
      body,
    });
    const refreshedTokens = await response.json();
    if (!response.ok) throw refreshedTokens;
    const nextToken: JWT = {
      ...token,
      accessToken: refreshedTokens.access_token,
      accessTokenExpires: Date.now() + refreshedTokens.expires_in * 1000,
      refreshToken: refreshedTokens.refresh_token ?? token.refreshToken,
      refreshTokenExpires:
        typeof refreshedTokens.refresh_expires_in === "number" &&
        refreshedTokens.refresh_expires_in > 0
          ? Date.now() + refreshedTokens.refresh_expires_in * 1000
          : token.refreshTokenExpires,
      idToken: refreshedTokens.id_token ?? token.idToken,
    };
    delete nextToken.error;
    return nextToken;
  } catch {
    return {
      ...token,
      error: "RefreshAccessTokenError",
    };
  }
};
