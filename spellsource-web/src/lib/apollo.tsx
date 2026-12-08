import { ApolloProvider } from "@apollo/client/react";
import { ApolloClient, createHttpLink, InMemoryCache } from "@apollo/client";
import { setContext } from "@apollo/client/link/context";
import { FunctionComponent, PropsWithChildren, RefObject, useMemo } from "react";
import { useSession } from "next-auth/react";
import { graphqlHost } from "./config";

export const ApolloClientProvider: FunctionComponent<PropsWithChildren> = ({ children }) => {
  const { data: session } = useSession();
  const owner = session?.token?.sub;
  // Each identity gets its own cache. Token refreshes for the same user keep that cache.
  const connection = useMemo(() => {
    const tokenRef = { current: null as string | null };
    return { tokenRef, client: createApolloClient(tokenRef) };
  }, [owner]);
  connection.tokenRef.current = session?.token?.accessToken ?? null;
  return <ApolloProvider client={connection.client}>{children}</ApolloProvider>;
};

export const createApolloClient = (tokenRef: RefObject<string | null>) => {
  return new ApolloClient({
    link: setContext((_, { headers, ...context }) => ({
      headers: {
        ...headers,
        Authorization: tokenRef.current ? `Bearer ${tokenRef.current}` : "",
      },
      ...context,
    })).concat(
      createHttpLink({
        uri: graphqlHost + "/graphql",
        fetch,
      })
    ),
    devtools: { enabled: process.env.NODE_ENV !== "production" },
    cache: new InMemoryCache(),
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
};
