import { context as otelContext, propagation } from "@opentelemetry/api";
import { buildHTTPExecutor } from "@graphql-tools/executor-http";
import { schemaFromExecutor, wrapSchema } from "@graphql-tools/wrap";
import { Executor, observableToAsyncIterable } from "@graphql-tools/utils";
import { GraphQLSchema, getOperationAST, print } from "graphql";
import { createClient } from "graphql-ws";
import WebSocket from "ws";
import {
  schemaRetryAttempts,
  schemaRetryDelayMs,
  spellsourceHost,
  spellsourcePort,
} from "../config";
import { AuthRequest } from "../auth";

const spellsourceEndpoint = `http://${spellsourceHost}:${spellsourcePort}/graphql`;

export const buildUpstreamHeaders = (
  request?: {
    context?: unknown;
  },
  options?: { skipTraceHeaders?: boolean }
): Record<string, string> => {
  const req = request?.context as AuthRequest | undefined;
  const out: Record<string, string> = {};
  if (req?.token) {
    out.Authorization = `Bearer ${req.token}`;
  }
  if (options?.skipTraceHeaders) {
    return out;
  }
  const rawHeaders = (
    req as { headers?: Record<string, string | string[] | undefined> } | undefined
  )?.headers;
  if (rawHeaders) {
    for (const name of ["traceparent", "tracestate", "baggage"] as const) {
      const val = rawHeaders[name];
      if (typeof val === "string" && val.trim()) {
        out[name] = name === "traceparent" && val.includes(",") ? (val.split(",").pop() || val).trim() : val;
      } else if (Array.isArray(val) && val.length > 0 && val[0]) {
        out[name] = name === "baggage" ? val.join(",") : val[0];
      }
    }
  }
  propagation.inject(otelContext.active(), out);
  return out;
};

// HTTP executor — used for queries and mutations.
const httpExecutor = buildHTTPExecutor({
  endpoint: spellsourceEndpoint,
  // Each upstream request must run with its caller's credentials.
  deduplicateInflightRequests: false,
  headers: (request): Record<string, string> =>
    buildUpstreamHeaders(request, {
      skipTraceHeaders: Boolean(
        (globalThis as { __spellsourceGraphqlUndiciActive?: boolean })
          .__spellsourceGraphqlUndiciActive
      ),
    }),
});

// WebSocket executor — used for subscriptions. Forwards subscription operations
// to the Java backend's graphql-transport-ws endpoint at /graphql, opening a fresh
// graphql-ws connection per subscription so the auth token can be passed via
// connection_init payload (which the backend's GraphQLWSHandler reads).
export const wsExecutor: Executor = (executionRequest) => {
  const req = executionRequest.context as AuthRequest | undefined;
  const token = req?.token;

  const client = createClient({
    url: `ws://${spellsourceHost}:${spellsourcePort}/graphql`,
    webSocketImpl: WebSocket,
    connectionParams: token ? { Authorization: `Bearer ${token}` } : {},
    lazy: false,
  });

  return observableToAsyncIterable({
    subscribe: (observer) => {
      const unsubscribe = client.subscribe(
        {
          query: print(executionRequest.document),
          variables: executionRequest.variables as Record<string, unknown>,
          operationName: executionRequest.operationName,
          extensions: executionRequest.extensions as Record<string, unknown>,
        },
        {
          next: (data) => observer.next?.(data as never),
          error: (err) => {
            if (!observer.error) return;
            if (err instanceof Error) {
              observer.error(err);
            } else if (Array.isArray(err)) {
              observer.error(new Error(err.map((e) => (e as { message: string }).message).join(", ")));
            } else {
              observer.error(new Error(`Subscription error: ${JSON.stringify(err)}`));
            }
          },
          complete: () => observer.complete?.(),
        },
      );
      return {
        unsubscribe: () => {
          unsubscribe();
          void Promise.resolve(client.dispose()).catch(() => {
            // Disposal awaits any in-flight handshake. A backend disconnect can
            // reject it after this subscription has already been cancelled.
          });
        },
      };
    },
  });
};

const executor: Executor = (executionRequest) => {
  const operationAST = getOperationAST(executionRequest.document, executionRequest.operationName);
  if (operationAST?.operation === "subscription") {
    return wsExecutor(executionRequest);
  }
  return httpExecutor(executionRequest);
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const createBackendSchema = async (): Promise<GraphQLSchema> => {
  for (let attempt = 1; attempt <= schemaRetryAttempts; attempt++) {
    try {
      return await schemaFromExecutor(httpExecutor);
    } catch (error) {
      if (attempt === schemaRetryAttempts) {
        throw error;
      }

      const message = error instanceof Error ? error.message : String(error);
      console.log(
        `Spellsource backend schema not ready at ${spellsourceEndpoint}; retrying in ${schemaRetryDelayMs}ms ` +
          `(${attempt}/${schemaRetryAttempts}): ${message}`,
      );
      await delay(schemaRetryDelayMs);
    }
  }

  throw new Error("Unreachable schema retry state");
};

export const createSpellsourceSchema = async () =>
  wrapSchema({
    schema: await createBackendSchema(),
    executor,
  });
