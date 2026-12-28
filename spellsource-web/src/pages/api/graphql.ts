import type { NextApiRequest, NextApiResponse } from "next";
import type { Server } from "node:http";
import type { WebSocketServer } from "ws";
import {
  createAuthoringAgentGraphQLSchema,
  createAuthoringGraphQLHttpHandler,
  createAuthoringGraphQLWsServer,
} from "../../server/authoring/graphql-subgraph";

const GRAPHQL_WS_SYMBOL = Symbol.for("spellsource.authoringGraphQLWsServer");

const schema = createAuthoringAgentGraphQLSchema();
const httpHandler = createAuthoringGraphQLHttpHandler(schema);

function ensureGraphQLWsAttached(server: (Server & { [GRAPHQL_WS_SYMBOL]?: WebSocketServer }) | undefined) {
  if (!server || server[GRAPHQL_WS_SYMBOL]) return;
  const { wss } = createAuthoringGraphQLWsServer(schema);
  server[GRAPHQL_WS_SYMBOL] = wss;
}

export default async function authoringGraphQLHandler(
  req: NextApiRequest,
  res: NextApiResponse
): Promise<void> {
  const httpServer = (res.socket as { server?: Server & { [GRAPHQL_WS_SYMBOL]?: WebSocketServer } } | null)?.server;
  ensureGraphQLWsAttached(httpServer);
  if (req.method === "GET" && req.query.init === "1") {
    res.status(200).json({ ok: true, subscriptionsReady: Boolean(httpServer?.[GRAPHQL_WS_SYMBOL]) });
    return;
  }
  await httpHandler(req, res);
}

export const config = {
  api: {
    bodyParser: false,
    responseLimit: false,
  },
};
