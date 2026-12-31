import { ApolloProvider, useApolloClient } from "@apollo/client/react";
import { ApolloClient, ApolloLink, HttpLink, InMemoryCache, Observable } from "@apollo/client";
import { setContext } from "@apollo/client/link/context";
import { GraphQLWsLink } from "@apollo/client/link/subscriptions";
import { getMainDefinition } from "@apollo/client/utilities";
import { createClient as createGraphQLWsClient, type Client as GraphQLWsClient } from "graphql-ws";
import { FunctionComponent, PropsWithChildren, RefObject, useEffect, useMemo } from "react";
import { getSession, useSession } from "next-auth/react";
import { graphqlHost } from "./config";

export function toGraphQLWsUri(httpBaseOrUri: string): string {
  const normalized = httpBaseOrUri.replace(/\/+$/, "").replace(/\/graphql$/, "");
  return `${normalized.replace(/^http:\/\//, "ws://").replace(/^https:\/\//, "wss://")}/subscriptions`;
}

export function decodeJwtExpiryMs(token: string | null | undefined): number | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const json =
      typeof atob === "function"
        ? atob(padded)
        : Buffer.from(padded, "base64").toString("utf8");
    const payload = JSON.parse(json) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp)
      ? payload.exp * 1000
      : null;
  } catch {
    return null;
  }
}

export function isJwtExpiringSoon(
  token: string | null | undefined,
  leewayMs = 45_000
): boolean {
  const expMs = decodeJwtExpiryMs(token);
  if (expMs === null) return false;
  return expMs - Date.now() <= leewayMs;
}

function isUnauthenticatedGraphQLResult(result: {
  errors?: ReadonlyArray<{
    message?: string;
    extensions?: Record<string, unknown>;
  }>;
}): boolean {
  if (!result.errors?.length) return false;
  return result.errors.some((err) => {
    const code = err?.extensions?.code;
    if (code === "UNAUTHENTICATED") return true;
    const msg = err?.message ?? "";
    return /UNAUTHENTICATED|Invalid or expired authentication token|Authentication required/i.test(
      msg
    );
  });
}

function isHttp401Error(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const statusCode = (err as { statusCode?: unknown }).statusCode;
  if (statusCode === 401) return true;
  const responseStatus = (err as { response?: { status?: unknown } }).response?.status;
  return responseStatus === 401;
}

export interface CreateApolloClientOptions {
  httpUri?: string;
  wsUri?: string;
  webSocketImpl?: unknown;
  fetchImpl?: typeof fetch;
  refreshAccessToken?: () => Promise<string | null>;
}

const clientTokenRefs = new WeakMap<
  ApolloClient,
  { tokenRef: { current: string | null }; refresh?: () => Promise<string | null> }
>();

interface SyncedSessionShape {
  token?: { accessToken?: string; error?: string; sub?: string };
}

/**
 * Refreshes the NextAuth browser session and synchronously updates the `ApolloClient`'s
 * live `tokenRef.current` before returning, avoiding any React re-render lag when an
 * explicit `Retry` query fires immediately after `updateSession()` / `getSession()`.
 */
export async function syncApolloAuthSession(
  client: ApolloClient,
  updateSession?: () => Promise<unknown>
): Promise<{ accessToken: string | null; sessionExpired: boolean }> {
  const registered = clientTokenRefs.get(client);
  let sessionObj: SyncedSessionShape | null = null;

  if (typeof updateSession === "function") {
    sessionObj = ((await Promise.resolve(updateSession()).catch(() => null)) ??
      null) as SyncedSessionShape | null;
  }
  if (!sessionObj?.token) {
    sessionObj = ((await Promise.resolve(getSession()).catch(() => null)) ??
      null) as SyncedSessionShape | null;
  }

  const sessionExpired = sessionObj?.token?.error === "RefreshAccessTokenError";
  const nextToken = sessionExpired
    ? null
    : ((sessionObj?.token?.accessToken as string | undefined) ?? null);

  if (registered) {
    if (sessionExpired) {
      registered.tokenRef.current = null;
    } else if (nextToken) {
      registered.tokenRef.current = nextToken;
    }
  }
  return {
    accessToken: registered?.tokenRef.current ?? nextToken,
    sessionExpired,
  };
}

export const ApolloClientProvider: FunctionComponent<PropsWithChildren> = ({ children }) => {
  const { data: session } = useSession();
  const sessionExpired = session?.token?.error === "RefreshAccessTokenError";
  const owner = sessionExpired ? undefined : session?.token?.sub;
  // Each identity gets its own cache. Token refreshes for the same user keep that cache.
  const connection = useMemo(() => {
    const tokenRef: { current: string | null } = { current: null };
    const refreshAccessToken = async (): Promise<string | null> => {
      try {
        const fresh = await getSession();
        if (!fresh?.token || fresh.token.error === "RefreshAccessTokenError") {
          tokenRef.current = null;
          return null;
        }
        const nextToken = (fresh.token.accessToken as string | undefined) ?? null;
        tokenRef.current = nextToken;
        return nextToken;
      } catch {
        return tokenRef.current;
      }
    };
    return {
      tokenRef,
      ...createApolloClientWithDispose(tokenRef, {
        ...(owner ? { refreshAccessToken } : {}),
      }),
    };
  }, [owner]);
  if (sessionExpired) {
    connection.tokenRef.current = null;
  } else if (session?.token?.accessToken) {
    // Only overwrite when NextAuth has a newer or initial non-expiring token so an
    // out-of-band `getSession()` refresh inside Apollo isn't clobbered by a stale render.
    const incoming = session.token.accessToken;
    const currentExp = decodeJwtExpiryMs(connection.tokenRef.current);
    const incomingExp = decodeJwtExpiryMs(incoming);
    if (
      !connection.tokenRef.current ||
      incomingExp === null ||
      currentExp === null ||
      incomingExp >= currentExp
    ) {
      connection.tokenRef.current = incoming;
    }
  } else if (!owner) {
    connection.tokenRef.current = null;
  }
  useEffect(() => () => {
    connection.dispose();
  }, [connection]);
  return <ApolloProvider client={connection.client}>{children}</ApolloProvider>;
};

let standaloneFallbackClient: ApolloClient | null = null;

function getStandaloneFallbackApolloClient(): ApolloClient {
  if (!standaloneFallbackClient) {
    standaloneFallbackClient = new ApolloClient({
      link: new HttpLink({
        uri: `${graphqlHost.replace(/\/+$/, "")}/graphql`,
        fetch: (uri, options) => globalThis.fetch(uri, options),
      }),
      cache: new InMemoryCache(),
    });
  }
  return standaloneFallbackClient;
}

/**
 * Returns the active `<ApolloProvider>` client (always present in pages wrapped by `_app.tsx`),
 * or a fetch-delegating fallback `ApolloClient` when an authoring component is rendered directly
 * in an isolated component unit test without `<ApolloProvider>`.
 */
export function useAuthoringApolloClient(): ApolloClient {
  try {
    const client = useApolloClient();
    if (client) return client;
  } catch {
    // Standalone component render outside <ApolloProvider>
  }
  return getStandaloneFallbackApolloClient();
}

export function createApolloClientWithDispose(
  tokenRef: RefObject<string | null>,
  options?: CreateApolloClientOptions
): { client: ApolloClient; dispose: () => void } {
  const httpUri = options?.httpUri ?? `${graphqlHost.replace(/\/+$/, "")}/graphql`;
  const wsUri = options?.wsUri ?? toGraphQLWsUri(httpUri);

  const mutableTokenRef = tokenRef as { current: string | null };
  let inflightRefresh: Promise<string | null> | null = null;
  const ensureFreshToken = async (force = false): Promise<string | null> => {
    const refreshFn = options?.refreshAccessToken;
    if (!refreshFn) return mutableTokenRef.current;
    const current = mutableTokenRef.current;
    if (!force && (!current || !isJwtExpiringSoon(current))) {
      return current;
    }
    if (!inflightRefresh) {
      inflightRefresh = refreshFn()
        .then((next) => {
          mutableTokenRef.current = next;
          return next;
        })
        .catch(() => mutableTokenRef.current)
        .finally(() => {
          inflightRefresh = null;
        });
    }
    return inflightRefresh;
  };

  const authLink = setContext(async (_, { headers, ...context }) => {
    const activeToken = await ensureFreshToken(false);
    return {
      headers: {
        ...headers,
        ...(activeToken && !headers?.Authorization && !headers?.authorization
          ? { Authorization: `Bearer ${activeToken}` }
          : {}),
      },
      ...context,
    };
  });

  const authRetryLink = new ApolloLink((operation, forward) => {
    if (!options?.refreshAccessToken) {
      return forward(operation);
    }
    return new Observable((observer) => {
      let innerSub: { unsubscribe: () => void } | null = null;
      let closed = false;
      let retryPending = false;
      const usedToken = mutableTokenRef.current;

      const retryWithRefreshedToken = (fallbackAction: () => void) => {
        if (operation.getContext().authRetried) {
          fallbackAction();
          return;
        }
        retryPending = true;
        void ensureFreshToken(true).then((refreshed) => {
          retryPending = false;
          if (closed) return;
          if (!refreshed || (refreshed === usedToken && isJwtExpiringSoon(refreshed, 0))) {
            fallbackAction();
            return;
          }
          operation.setContext(({ headers = {} }: { headers?: Record<string, string> }) => {
            const cleaned = { ...headers };
            delete cleaned.Authorization;
            delete cleaned.authorization;
            return {
              authRetried: true,
              headers: {
                ...cleaned,
                Authorization: `Bearer ${refreshed}`,
              },
            };
          });
          innerSub = forward(operation).subscribe({
            next: (val) => observer.next(val),
            error: (err) => observer.error(err),
            complete: () => observer.complete(),
          });
        });
      };

      const outerSub = forward(operation).subscribe({
        next: (result) => {
          if (!operation.getContext().authRetried && isUnauthenticatedGraphQLResult(result)) {
            retryWithRefreshedToken(() => {
              observer.next(result);
              observer.complete();
            });
            return;
          }
          observer.next(result);
        },
        error: (err) => {
          if (!operation.getContext().authRetried && isHttp401Error(err)) {
            retryWithRefreshedToken(() => observer.error(err));
            return;
          }
          observer.error(err);
        },
        complete: () => {
          if (!innerSub && !retryPending) {
            observer.complete();
          }
        },
      });

      return () => {
        closed = true;
        outerSub.unsubscribe();
        innerSub?.unsubscribe();
      };
    });
  });

  const httpLink = ApolloLink.from([
    authRetryLink,
    authLink,
    new HttpLink({
      uri: httpUri,
      fetch: options?.fetchImpl ?? fetch,
    }),
  ]);

  let wsClient: GraphQLWsClient | null = null;
  let link: ApolloLink = httpLink;

  if (typeof window !== "undefined" || options?.webSocketImpl) {
    wsClient = createGraphQLWsClient({
      url: wsUri,
      ...(options?.webSocketImpl ? { webSocketImpl: options.webSocketImpl } : {}),
      connectionParams: async () => {
        const activeToken = await ensureFreshToken(false);
        return activeToken ? { Authorization: `Bearer ${activeToken}` } : {};
      },
      lazy: true,
      keepAlive: 15_000,
      retryAttempts: 5,
    });
    const wsLink = new GraphQLWsLink(wsClient);
    link = ApolloLink.split(
      ({ query }) => {
        const definition = getMainDefinition(query);
        return (
          definition.kind === "OperationDefinition" &&
          definition.operation === "subscription"
        );
      },
      wsLink,
      httpLink
    );
  }

  const client = new ApolloClient({
    link,
    devtools: { enabled: process.env.NODE_ENV !== "production" },
    cache: new InMemoryCache({
      typePolicies: {
        Query: {
          fields: {
            authoringConversations: {
              merge(_existing, incoming) {
                return incoming;
              },
            },
            authoringProjects: {
              merge(_existing, incoming) {
                return incoming;
              },
            },
          },
        },
        AuthoringProject: {
          keyFields: ["id"],
          fields: {
            revisions: {
              merge(_existing, incoming) {
                return incoming;
              },
            },
            threads: {
              merge(_existing, incoming) {
                return incoming;
              },
            },
            snapshots: {
              merge(_existing, incoming) {
                return incoming;
              },
            },
          },
        },
        AuthoringRevision: {
          keyFields: ["id"],
        },
        AuthoringThreadSummary: {
          keyFields: ["id"],
        },
        AuthoringSnapshotSummary: {
          keyFields: ["id"],
        },
        AuthoringArtReviewState: {
          keyFields: ["id"],
          fields: {
            appliedProposalIds: {
              merge(_existing, incoming) {
                return incoming;
              },
            },
          },
        },
        AuthoringPendingChangesState: {
          keyFields: ["id"],
          fields: {
            items: {
              merge(_existing, incoming) {
                return incoming;
              },
            },
          },
        },
        AuthoringArtifactItem: {
          keyFields: ["id"],
        },
        AuthoringArtifactVersion: {
          keyFields: ["id"],
        },
        AuthoringConversationState: {
          keyFields: ["threadId"],
        },
        AuthoringFollowUp: {
          keyFields: ["id"],
        },
        AuthoringFollowUpQueue: {
          merge(_existing, incoming) {
            return incoming;
          },
        },
        AuthoringModelInfo: {
          keyFields: ["id"],
        },
      },
    }),
    defaultOptions: {
      query: {
        fetchPolicy: "cache-first",
      },
      watchQuery: {
        fetchPolicy: "cache-and-network",
        nextFetchPolicy: "cache-first",
        notifyOnNetworkStatusChange: true,
      },
      mutate: {
        fetchPolicy: "network-only",
      },
    },
  });

  clientTokenRefs.set(client, {
    tokenRef: mutableTokenRef,
    refresh: options?.refreshAccessToken,
  });

  return {
    client,
    dispose: () => {
      clientTokenRefs.delete(client);
      void Promise.resolve(wsClient?.dispose()).catch(() => undefined);
      client.stop();
    },
  };
}

export const createApolloClient = (
  tokenRef: RefObject<string | null>,
  options?: CreateApolloClientOptions
) => createApolloClientWithDispose(tokenRef, options).client;
