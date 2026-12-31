import { ApolloProvider, useApolloClient } from "@apollo/client/react";
import { ApolloClient, ApolloLink, HttpLink, InMemoryCache } from "@apollo/client";
import { setContext } from "@apollo/client/link/context";
import { GraphQLWsLink } from "@apollo/client/link/subscriptions";
import { getMainDefinition } from "@apollo/client/utilities";
import { createClient as createGraphQLWsClient, type Client as GraphQLWsClient } from "graphql-ws";
import { FunctionComponent, PropsWithChildren, RefObject, useEffect, useMemo } from "react";
import { useSession } from "next-auth/react";
import { graphqlHost } from "./config";

export function toGraphQLWsUri(httpBaseOrUri: string): string {
  const normalized = httpBaseOrUri.replace(/\/+$/, "").replace(/\/graphql$/, "");
  return `${normalized.replace(/^http:\/\//, "ws://").replace(/^https:\/\//, "wss://")}/subscriptions`;
}

export interface CreateApolloClientOptions {
  httpUri?: string;
  wsUri?: string;
  webSocketImpl?: unknown;
  fetchImpl?: typeof fetch;
}

export const ApolloClientProvider: FunctionComponent<PropsWithChildren> = ({ children }) => {
  const { data: session } = useSession();
  const owner = session?.token?.sub;
  // Each identity gets its own cache. Token refreshes for the same user keep that cache.
  const connection = useMemo(() => {
    const tokenRef = { current: null as string | null };
    return { tokenRef, ...createApolloClientWithDispose(tokenRef) };
  }, [owner]);
  connection.tokenRef.current = session?.token?.accessToken ?? null;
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

  const authLink = setContext((_, { headers, ...context }) => ({
    headers: {
      ...headers,
      ...(tokenRef.current && !headers?.Authorization && !headers?.authorization
        ? { Authorization: `Bearer ${tokenRef.current}` }
        : {}),
    },
    ...context,
  }));

  const httpLink = authLink.concat(
    new HttpLink({
      uri: httpUri,
      fetch: options?.fetchImpl ?? fetch,
    })
  );

  let wsClient: GraphQLWsClient | null = null;
  let link: ApolloLink = httpLink;

  if (typeof window !== "undefined" || options?.webSocketImpl) {
    wsClient = createGraphQLWsClient({
      url: wsUri,
      ...(options?.webSocketImpl ? { webSocketImpl: options.webSocketImpl } : {}),
      connectionParams: () =>
        tokenRef.current ? { Authorization: `Bearer ${tokenRef.current}` } : {},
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

  return {
    client,
    dispose: () => {
      void Promise.resolve(wsClient?.dispose()).catch(() => undefined);
      client.stop();
    },
  };
}

export const createApolloClient = (
  tokenRef: RefObject<string | null>,
  options?: CreateApolloClientOptions
) => createApolloClientWithDispose(tokenRef, options).client;
