import type { NextApiRequest, NextApiResponse } from "next";
import { getServerConfig } from "../config";
import { getSessionDirect } from "../../pages/api/auth/[...nextauth]";
import { AuthoringGraphQLDataClient } from "./graphql-data-client";

export interface ResolvedAuthoringAuth {
  userSub: string;
  accessToken: string;
  email?: string;
}

export function decodeJwtClaimsUnverified(bearerToken: string): { sub?: string; email?: string } {
  const parts = bearerToken.split(".");
  if (parts.length !== 3) return {};
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = JSON.parse(json) as { sub?: unknown; email?: unknown };
    return {
      sub: typeof parsed.sub === "string" ? parsed.sub : undefined,
      email: typeof parsed.email === "string" ? parsed.email : undefined,
    };
  } catch {
    return {};
  }
}

export async function resolveAuthoringCallerAuth(
  req: NextApiRequest,
  options?: { allowDevAnonymous?: boolean; allowBearerHeader?: boolean }
): Promise<ResolvedAuthoringAuth | null> {
  const { auth } = getServerConfig();
  if (options?.allowBearerHeader) {
    const authHeader = req.headers?.authorization;
    if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
      const accessToken = authHeader.slice(7).trim();
      if (accessToken) {
        if (auth.allowInsecureDevAuth) {
          const claims = decodeJwtClaimsUnverified(accessToken);
          return {userSub: claims.sub || `bearer:${accessToken.slice(0, 24)}`, accessToken, email: claims.email};
        }
        // A sandbox mount derives from this subject. Validate externally supplied bearer
        // tokens with the configured issuer before using any claims to select a workspace.
        try {
          const response = await fetch(`${auth.issuer}/protocol/openid-connect/userinfo`, {
            headers: {Authorization: `Bearer ${accessToken}`}, signal: AbortSignal.timeout(5000),
          });
          if (!response.ok) return null;
          const user = await response.json();
          if (typeof user.sub !== "string" || !user.sub) return null;
          return {userSub: user.sub, accessToken, email: typeof user.email === "string" ? user.email : undefined};
        } catch { return null; }
      }
    }
  }

  const session = await getSessionDirect(req).catch(() => null);
  if (session?.token?.sub) {
    return {
      userSub: session.token.sub,
      accessToken: (session.token.accessToken as string | undefined) ?? "",
      email: session.user?.email ?? undefined,
    };
  }

  const allowDevAnon = Boolean(options?.allowDevAnonymous) && auth.allowInsecureDevAuth;
  if (allowDevAnon) {
    const devHeader = req.headers?.["x-spellsource-dev-user"];
    const devUser =
      (Array.isArray(devHeader) ? devHeader[0] : devHeader)?.trim() || "dev-local-user";
    return { userSub: devUser, accessToken: "" };
  }

  return null;
}

export async function requireAuthoringApiAuth(
  req: NextApiRequest,
  res: NextApiResponse,
  options?: {
    allowedMethods?: string[];
    allowDevAnonymous?: boolean;
    allowBearerHeader?: boolean;
  }
): Promise<ResolvedAuthoringAuth | null> {
  if (
    options?.allowedMethods &&
    options.allowedMethods.length > 0 &&
    !options.allowedMethods.includes(req.method ?? "")
  ) {
    res.status(405).json({ error: "Method not allowed" });
    return null;
  }

  const auth = await resolveAuthoringCallerAuth(req, {
    allowDevAnonymous: options?.allowDevAnonymous,
    allowBearerHeader: options?.allowBearerHeader ?? true,
  });
  if (!auth) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }
  return auth;
}

export function parseNextApiJsonBody<T>(req: NextApiRequest): T {
  return (typeof req.body === "string" ? JSON.parse(req.body) : req.body ?? {}) as T;
}

export function queryText(req: NextApiRequest, key: string): string {
  const val = req.query[key];
  return typeof val === "string" ? val.trim() : "";
}

export async function requireAuthoringGqlContext(
  req: NextApiRequest,
  res: NextApiResponse,
  allowedMethods: string[] = ["GET", "POST"]
): Promise<{ auth: ResolvedAuthoringAuth; gqlClient: AuthoringGraphQLDataClient } | null> {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, { allowedMethods });
  if (!auth) return null;
  return { auth, gqlClient: new AuthoringGraphQLDataClient(auth) };
}
