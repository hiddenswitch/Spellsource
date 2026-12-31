import { subscriptionToken } from "./subscription-token";
import { ApolloServer } from "@apollo/server";
import { expressMiddleware } from "@as-integrations/express5";
import {
  ApolloServerPluginLandingPageLocalDefault,
  ApolloServerPluginLandingPageProductionDefault,
} from "@apollo/server/plugin/landingPage/default";
import express, { Application } from "express";
import { createLiveSchemaGateway } from "./schema/stitching";
import { AuthRequest, matchesPgJwtSecret, verifyBearerToken } from "./auth";
import { isMaintenanceMode, isProduction } from "./config";
import { WebSocketServer } from "ws";
import { Server } from "node:http";
import { GRAPHQL_TRANSPORT_WS_PROTOCOL } from "graphql-ws";
import { useServer } from "graphql-ws/use/ws";
import { NoSchemaIntrospectionCustomRule, execute, subscribe, validate } from "graphql";
import { GRAPHQL_WS, SubscriptionServer } from "subscriptions-transport-ws";
import { ApolloServerPluginDrainHttpServer } from "@apollo/server/plugin/drainHttpServer";

async function resolveVerifiedSubscriptionContext(
  rawToken: string | undefined
): Promise<Partial<Pick<AuthRequest, "admin" | "auth" | "token">>> {
  if (!rawToken) return {};
  if (matchesPgJwtSecret(rawToken)) {
    return { token: rawToken, admin: true };
  }
  const auth = await verifyBearerToken(rawToken);
  return { token: rawToken, auth };
}

export const setupApolloServer = async (app: Application, httpServer: Server): Promise<ApolloServer> => {
  const liveGateway = createLiveSchemaGateway();
  const graphqlWsServer = new WebSocketServer({ noServer: true });
  const legacyWsServer = new WebSocketServer({ noServer: true });
  let serverCleanup: { dispose: () => Promise<void> | void } | null = null;

  const apolloServer = new ApolloServer({
    gateway: liveGateway,
    plugins: [
      isProduction
        ? ApolloServerPluginLandingPageProductionDefault()
        : ApolloServerPluginLandingPageLocalDefault({ embed: true }),
      ApolloServerPluginDrainHttpServer({ httpServer }),
      {
        async serverWillStart() {
          return {
            async drainServer() {
              const reason = isMaintenanceMode ? "maintenance" : "service restart";
              for (const server of [graphqlWsServer, legacyWsServer]) {
                for (const client of server.clients) client.close(1012, reason);
              }
              await serverCleanup?.dispose();
            },
          };
        },
      },
    ],
  });

  await apolloServer.start();

  // Modern graphql-transport-ws protocol (graphql-ws library) — reads live hot-reloaded schema
  serverCleanup = useServer(
    {
      schema: () => liveGateway.getCurrentSchema(),
      onConnect: async (ctx) => {
        const token = subscriptionToken(ctx.connectionParams, ctx.extra.request.url);
        if (token) {
          await resolveVerifiedSubscriptionContext(token);
        }
        return true;
      },
      onSubscribe: () => {
        if (!isProduction) return;
        return undefined;
      },
      validate: (targetSchema, documentAST, rules) =>
        validate(
          targetSchema,
          documentAST,
          isProduction ? [...(rules ?? []), NoSchemaIntrospectionCustomRule] : rules
        ),
      // The context returned here is passed as `executionRequest.context` to
      // schema executors — including the wsExecutor in spellsource.ts which
      // reads `token` to forward auth to the Java backend's connection_init.
      context: async (ctx) => {
        const token = subscriptionToken(ctx.connectionParams, ctx.extra.request.url);
        return resolveVerifiedSubscriptionContext(token);
      },
    },
    graphqlWsServer,
  );

  // Legacy graphql-ws subprotocol (subscriptions-transport-ws library) — for Strawberry Shake clients
  SubscriptionServer.create(
    {
      schema: liveGateway.getCurrentSchema(),
      execute: execute as any,
      subscribe: subscribe as any,
      validationRules: isProduction ? [NoSchemaIntrospectionCustomRule] : [],
      onConnect: async (_params: any, _ws: any, connectionContext: any) => {
        // onConnect's return value becomes the operation context for execute/subscribe.
        const token = subscriptionToken(_params, connectionContext?.request?.url);
        console.log(`[legacy-ws] client connected, hasToken=${!!token}`);
        return resolveVerifiedSubscriptionContext(token);
      },
      onOperation: (_msg: any, params: any) => {
        return { ...params, schema: liveGateway.getCurrentSchema() };
      },
      onDisconnect: () => {
        console.log("[legacy-ws] client disconnected");
      },
    },
    legacyWsServer,
  );

  // Route WebSocket upgrade requests to the correct subprotocol handler
  httpServer.on("upgrade", (req, socket, head) => {
    if (!req.url?.startsWith("/subscriptions")) return;

    const protocolHeader = req.headers["sec-websocket-protocol"];
    const protocols = Array.isArray(protocolHeader)
      ? protocolHeader
      : protocolHeader?.split(",").map((p) => p.trim());

    console.log(`[ws-upgrade] protocols requested: ${JSON.stringify(protocols)}`);

    const wss =
      protocols?.includes(GRAPHQL_WS) && !protocols.includes(GRAPHQL_TRANSPORT_WS_PROTOCOL)
        ? legacyWsServer
        : graphqlWsServer;

    console.log(`[ws-upgrade] routing to: ${wss === legacyWsServer ? "legacy" : "modern"}`);

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  app.use(
    "/graphql",
    express.json({ limit: "20mb" }),
    expressMiddleware(apolloServer, {
      context: async ({ req }) => req as AuthRequest,
    }),
  );

  return apolloServer;
};
