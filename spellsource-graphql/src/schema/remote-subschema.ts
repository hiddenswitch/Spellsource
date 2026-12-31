import { context as otelContext, propagation } from "@opentelemetry/api";
import { buildHTTPExecutor } from "@graphql-tools/executor-http";
import { schemaFromExecutor, wrapSchema } from "@graphql-tools/wrap";
import { Executor, observableToAsyncIterable } from "@graphql-tools/utils";
import { GraphQLSchema, getOperationAST, print } from "graphql";
import { createClient } from "graphql-ws";
import WebSocket from "ws";
import { schemaRetryAttempts, schemaRetryDelayMs } from "../config";
import { AuthRequest, sanitizeBaggageEnduserHeader } from "../auth";

export const buildUpstreamHeaders = (request?: {
  context?: unknown;
}): Record<string, string> => {
  const req = request?.context as AuthRequest | undefined;
  const out: Record<string, string> = {};
  if (req?.token && !req.admin) {
    out.Authorization = `Bearer ${req.token}`;
  }
  const rawHeaders = (
    req as { headers?: Record<string, string | string[] | undefined> } | undefined
  )?.headers;
  if (rawHeaders) {
    for (const name of ["traceparent", "tracestate", "baggage"] as const) {
      const val = rawHeaders[name];
      if (name === "baggage" && (req?.admin || req?.auth?.sub)) {
        const sanitized = sanitizeBaggageEnduserHeader(val, req?.auth?.sub);
        if (sanitized) out.baggage = sanitized;
        continue;
      }
      if (typeof val === "string" && val.trim()) {
        out[name] =
          name === "traceparent" && val.includes(",")
            ? (val.split(",").pop() || val).trim()
            : val;
      } else if (Array.isArray(val) && val.length > 0 && val[0]) {
        out[name] = name === "baggage" ? val.join(",") : val[0];
      }
    }
  }
  propagation.inject(otelContext.active(), out);
  if (out.baggage && (req?.admin || req?.auth?.sub)) {
    const sanitized = sanitizeBaggageEnduserHeader(out.baggage, req?.auth?.sub);
    if (sanitized) {
      out.baggage = sanitized;
    } else {
      delete out.baggage;
    }
  }
  return out;
};

export function createRemoteWsExecutor(wsEndpoint: string): Executor {
  return (executionRequest) => {
    const req = executionRequest.context as AuthRequest | undefined;
    const token = req?.admin ? undefined : req?.token;

    const client = createClient({
      url: wsEndpoint,
      webSocketImpl: WebSocket,
      connectionParams: token ? { Authorization: `Bearer ${token}` } : {},
      lazy: false,
      keepAlive: 15_000,
      retryAttempts: 5,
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
                observer.error(
                  new Error(err.map((e) => (e as { message: string }).message).join(", "))
                );
              } else {
                observer.error(new Error(`Subscription error: ${JSON.stringify(err)}`));
              }
            },
            complete: () => observer.complete?.(),
          }
        );
        return {
          unsubscribe: () => {
            unsubscribe();
            void Promise.resolve(client.dispose()).catch(() => {});
          },
        };
      },
    });
  };
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function createRemoteSubschema(options: {
  name: string;
  httpEndpoint: string;
  wsEndpoint: string;
  retryAttempts?: number;
  retryDelayMs?: number;
}) {
  const httpExecutor = buildHTTPExecutor({
    endpoint: options.httpEndpoint,
    deduplicateInflightRequests: false,
    headers: (request): Record<string, string> => buildUpstreamHeaders(request),
  });
  const wsExecutor = createRemoteWsExecutor(options.wsEndpoint);

  const executor: Executor = (executionRequest) => {
    const operationAST = getOperationAST(executionRequest.document, executionRequest.operationName);
    if (operationAST?.operation === "subscription") {
      return wsExecutor(executionRequest);
    }
    return httpExecutor(executionRequest);
  };

  const maxAttempts = options.retryAttempts ?? schemaRetryAttempts;
  const delayMs = options.retryDelayMs ?? schemaRetryDelayMs;
  let schema: GraphQLSchema | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      schema = await schemaFromExecutor(httpExecutor);
      break;
    } catch (error) {
      if (attempt === maxAttempts) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.log(
        `${options.name} schema not ready at ${options.httpEndpoint}; retrying in ${delayMs}ms ` +
          `(${attempt}/${maxAttempts}): ${message}`
      );
      await delay(delayMs);
    }
  }
  if (!schema) {
    throw new Error(`Unreachable schema retry state for ${options.name}`);
  }
  return wrapSchema({ schema, executor });
}
