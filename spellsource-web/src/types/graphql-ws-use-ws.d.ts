declare module "graphql-ws/use/ws" {
  import type { GraphQLSchema, execute, subscribe } from "graphql";
  import type { IncomingMessage } from "node:http";
  import type { WebSocketServer } from "ws";

  export interface UseServerOptions {
    schema: GraphQLSchema;
    execute?: typeof execute;
    subscribe?: typeof subscribe;
    context?: (ctx: {
      connectionParams?: Record<string, unknown>;
      extra?: { request?: IncomingMessage };
    }) => unknown;
  }

  export function useServer(
    options: UseServerOptions,
    wss: WebSocketServer
  ): { dispose: () => Promise<void> };
}
