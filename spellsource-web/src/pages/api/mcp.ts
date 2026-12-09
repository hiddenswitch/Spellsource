import type { NextApiRequest, NextApiResponse } from "next";
import { getSessionDirect } from "./auth/[...nextauth]";
import {
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  SpellsourceMcpServer,
} from "../../server/mcp/server";

function decodeJwtSubUnverified(bearerToken: string): { sub?: string; email?: string } {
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

async function resolveMcpCallerAuth(req: NextApiRequest): Promise<{
  userSub: string;
  accessToken: string;
  email?: string;
} | null> {
  const authHeader = req.headers?.authorization;
  if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    const accessToken = authHeader.slice(7).trim();
    if (accessToken) {
      const claims = decodeJwtSubUnverified(accessToken);
      const allowDevBearer =
        process.env.NODE_ENV !== "production" && !process.env.KUBERNETES_SERVICE_HOST;
      const userSub = claims.sub || (allowDevBearer ? `bearer:${accessToken.slice(0, 24)}` : "");
      if (userSub) {
        return { userSub, accessToken, email: claims.email };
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

export default async function spellsourceMcpApiHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.setHeader("Cache-Control", "private, no-store");

  const auth = await resolveMcpCallerAuth(req);
  if (!auth) {
    res.status(401).json({
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32001,
        message: "Authentication required (Keycloak Bearer JWT or NextAuth session cookie)",
      },
    });
    return;
  }

  if (req.method === "GET") {
    res.status(200).json({
      name: "spellsource-authoring-mcp",
      version: "0.10.0",
      protocolVersions: SUPPORTED_MCP_PROTOCOL_VERSIONS,
      status: "ok",
    });
    return;
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const defaultProjectId = Array.isArray(req.query?.projectId)
    ? req.query.projectId[0]
    : req.query?.projectId;

  const mcpServer = new SpellsourceMcpServer({
    userSub: auth.userSub,
    accessToken: auth.accessToken,
    email: auth.email,
    defaultProjectId,
  });

  if (typeof req.body === "string") {
    const out = await mcpServer.handleRawJson(req.body);
    if (out === null) {
      res.status(202).end();
      return;
    }
    res.status(200).json(out);
    return;
  }

  const out = await mcpServer.handlePayload(req.body);
  if (out === null) {
    res.status(202).end();
    return;
  }
  res.status(200).json(out);
}
