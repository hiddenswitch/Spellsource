import type { NextApiRequest, NextApiResponse } from "next";
import { resolveAuthoringCallerAuth } from "../../server/authoring/request-auth";
import {
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  SpellsourceMcpServer,
} from "../../server/mcp/server";

export default async function spellsourceMcpApiHandler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.setHeader("Cache-Control", "private, no-store");

  const auth = await resolveAuthoringCallerAuth(req, {
    allowDevAnonymous: true,
    allowBearerHeader: true,
  });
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
  if (auth.isGuest) {
    res.status(403).json({
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32003,
        message: "Sign in with a full Spellsource account to use the authoring MCP server",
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
