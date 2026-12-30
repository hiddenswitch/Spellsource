import NextAuth, { getServerSession, NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import KeycloakProvider from "next-auth/providers/keycloak";
import { encode, JWT } from "next-auth/jwt";
import { getServerConfig } from "../../../server/config";
import { isGuestUsername } from "../../../server/authoring/openfga-client";
import type { AuthoringGraphQLDataClient } from "../../../server/authoring/graphql-data-client";
import { NextApiRequest, NextApiResponse } from "next";

const initialAuthConfig = getServerConfig();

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

export const NextOptions: NextAuthOptions = {
  secret: initialAuthConfig.auth.sessionSecret,
  session: {
    strategy: "jwt",
  },
  providers: [
    KeycloakProvider({
      clientId: initialAuthConfig.auth.clientId,
      clientSecret: initialAuthConfig.auth.clientSecret,
      issuer: initialAuthConfig.auth.issuer,
      checks: initialAuthConfig.isProduction ? "pkce" : "none",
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
      name: "next-auth.pkce.code_verifier",
      options: {
        httpOnly: true,
        sameSite: "none",
        path: "/",
        secure: initialAuthConfig.isProduction,
      },
    },
  },
  events: {
    signOut: async ({ token }) => {
      if (token.isGuest || !token.idToken) return;
      const { auth } = getServerConfig();
      await fetch(
        `${auth.issuer}/protocol/openid-connect/logout?client_id=${auth.clientId}&id_token_hint=${token.idToken}`
      );
    },
  },
  callbacks: {
    session: async ({ session, token }) => {
      if (token) {
        session.token = token;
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
        return {
          ...token,
          sub: guestUser.id,
          name: guestUser.name,
          accessToken: guestUser.accessToken,
          accessTokenExpires: guestUser.accessTokenExpires,
          isGuest: true,
          user: { id: guestUser.id, name: guestUser.name },
        };
      }

      if (account && user) {
        const claims = account.access_token ? parseJwtIdentity(account.access_token) : {};
        return {
          ...token,
          idToken: account.id_token,
          accessToken: account.access_token,
          refreshToken: account.refresh_token,
          accessTokenExpires: account.expires_at! * 1000,
          refreshTokenExpires: Date.now() + (account.refresh_expires_in ?? 0) * 1000,
          sessionState: account.session_state,
          isGuest: isGuestUsername(claims.username ?? user.name),
          account,
          user,
        };
      }

      const tokenExpiresIn = (token.accessTokenExpires ?? 0) - Date.now();
      if (tokenExpiresIn <= 1000 * 60) {
        if (token.isGuest && !token.refreshToken) {
          try {
            const renewed = await mintKeycloakGuestViaGraphQL();
            return {
              ...token,
              sub: renewed.sub,
              name: renewed.username,
              accessToken: renewed.accessToken,
              accessTokenExpires: renewed.accessTokenExpires,
              isGuest: true,
              user: { id: renewed.sub, name: renewed.username },
            };
          } catch {
            return { ...token, error: "RefreshAccessTokenError" };
          }
        }
        return refreshAccessToken(token);
      }

      return token;
    },
  },
};

export default function nextAuthHandler(req: NextApiRequest, res: NextApiResponse) {
  return NextAuth(req, res, {
    ...NextOptions,
    secret: getServerConfig().auth.sessionSecret,
  });
}

const emptyResponse = {
  getHeader: () => {},
  setHeader: () => {},
  setCookie: () => {},
} as unknown as NextApiResponse;

export const getSessionDirect = async (req: NextApiRequest) =>
  getServerSession(req, emptyResponse, {
    ...NextOptions,
    secret: getServerConfig().auth.sessionSecret,
  });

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
    const nextAuthUrl = process.env.NEXTAUTH_URL ?? cfg.publicBaseUrl ?? "";
    const useSecureCookie = nextAuthUrl.startsWith("https://") || cfg.isProduction;
    const cookieName = `${useSecureCookie ? "__Secure-" : ""}next-auth.session-token`;
    res.setHeader(
      "Set-Cookie",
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
    return {
      ...token,
      accessToken: refreshedTokens.access_token,
      accessTokenExpires: Date.now() + refreshedTokens.expires_in * 1000,
      refreshToken: refreshedTokens.refresh_token ?? token.refreshToken,
      refreshTokenExpires: Date.now() + refreshedTokens.refresh_expires_in * 1000,
      idToken: refreshedTokens.id_token,
    };
  } catch {
    return {
      ...token,
      error: "RefreshAccessTokenError",
    };
  }
};
