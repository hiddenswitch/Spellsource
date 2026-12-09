import type { NextApiRequest, NextApiResponse } from "next";
import { getSessionDirect } from "../../pages/api/auth/[...nextauth]";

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
  if (options?.allowBearerHeader) {
    const authHeader = req.headers?.authorization;
    if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
      const accessToken = authHeader.slice(7).trim();
      if (accessToken) {
        const claims = decodeJwtClaimsUnverified(accessToken);
        const allowDevBearer =
          process.env.NODE_ENV !== "production" && !process.env.KUBERNETES_SERVICE_HOST;
        const userSub = claims.sub || (allowDevBearer ? `bearer:${accessToken.slice(0, 24)}` : "");
        if (userSub) {
          return { userSub, accessToken, email: claims.email };
        }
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

  const allowDevAnon =
    Boolean(options?.allowDevAnonymous) &&
    process.env.NODE_ENV !== "production" &&
    !process.env.KUBERNETES_SERVICE_HOST &&
    process.env.AUTHORING_REQUIRE_GRAPHQL !== "true";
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
