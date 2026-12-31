import { subscriptionToken } from "./subscription-token";
import { ApolloServer } from "@apollo/server";
import { expressMiddleware } from "@as-integrations/express5";
import {
  ApolloServerPluginLandingPageLocalDefault,
  ApolloServerPluginLandingPageProductionDefault,
} from "@apollo/server/plugin/landingPage/default";
import express, { Application, NextFunction, Request, Response } from "express";
import { createFullSchema } from "./schema/stitching";
import { AuthRequest, matchesPgJwtSecret, verifyBearerToken } from "./auth";
import { isMaintenanceMode, isProduction } from "./config";
import { WebSocketServer } from "ws";
import { Server } from "node:http";
import { GRAPHQL_TRANSPORT_WS_PROTOCOL } from "graphql-ws";
import { useServer } from "graphql-ws/use/ws";
import { NoSchemaIntrospectionCustomRule, execute, subscribe, validate } from "graphql";
import { GRAPHQL_WS, SubscriptionServer } from "subscriptions-transport-ws";
import { ApolloServerPluginDrainHttpServer } from "@apollo/server/plugin/drainHttpServer";

type Handler = (req: Request, res: Response, next: NextFunction) => void;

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
  const schema = await createFullSchema();

  // Modern graphql-transport-ws protocol (graphql-ws library)
  const graphqlWsServer = new WebSocketServer({ noServer: true });
  const serverCleanup = useServer(
    {
      schema,
      onConnect: async (ctx) => {
        const token = subscriptionToken(ctx.connectionParams, ctx.extra.request.url);
        if (token) {
          await resolveVerifiedSubscriptionContext(token);
        }
        return true;
      },
      onSubscribe: (_ctx, _id, payload) => {
        if (!isProduction) return;
        // Let graphql-ws run standard parse/validate, plus block production introspection over WS.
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
  const legacyWsServer = new WebSocketServer({ noServer: true });
  SubscriptionServer.create(
    {
      schema,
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
        return params;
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

  const apolloServer = new ApolloServer({
    schema,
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
              await serverCleanup.dispose();
            },
          };
        },
      },
    ],
  });

  await apolloServer.start();

  app.use("/graphql", addGraphqlCorsHeaders);
  app.use(
    "/graphql",
    express.json({ limit: "20mb" }),
    expressMiddleware(apolloServer, {
      context: async ({ req }) => req as AuthRequest,
    }),
  );

  return apolloServer;
};

const ALLOWED_GRAPHQL_ORIGINS = new Set([
  "https://spellsource.com",
  "https://www.spellsource.com",
  "https://playspellsource.com",
]);

export const addGraphqlCorsHeaders: Handler = (req, res, next) => {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  if (ALLOWED_GRAPHQL_ORIGINS.has(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader(
      "access-control-allow-headers",
      "Content-Type, Authorization, Accept, uber-trace-id, traceparent, tracestate, baggage"
    );
  }
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
};
