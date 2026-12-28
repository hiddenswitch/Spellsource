import { resolvePublicGraphqlHost } from "./public-config";

/**
 * Thin GraphQL client for Authoring Agent queries & mutations.
 * When an accessToken is available, talks directly to `graphql.spellsource.com/graphql`
 * (or configured NEXT_PUBLIC_GRAPHQL_HOST) so WebUI deploys never touch agent traffic.
 * Falls back to `/api/graphql` when called without a Bearer token.
 */
export interface AuthoringGraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string }>;
}

export function resolveAuthoringGraphQLEndpoint(accessToken?: string | null): string {
  if (accessToken && accessToken.trim()) {
    return `${resolvePublicGraphqlHost().replace(/\/+$/, "")}/graphql`;
  }
  return "/api/graphql";
}

export function resolveAuthoringGraphQLWsEndpoint(accessToken?: string | null): string {
  const base =
    accessToken && accessToken.trim()
      ? resolvePublicGraphqlHost().replace(/\/+$/, "")
      : typeof window !== "undefined"
      ? window.location.origin
      : "http://localhost:3000";
  return `${base.replace(/^http:\/\//, "ws://").replace(/^https:\/\//, "wss://")}/subscriptions`;
}

export async function executeAuthoringGraphQL<T>(
  query: string,
  variables?: Record<string, unknown>,
  options?: { signal?: AbortSignal; endpoint?: string; accessToken?: string | null }
): Promise<T> {
  const endpoint = options?.endpoint || resolveAuthoringGraphQLEndpoint(options?.accessToken);
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(options?.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
    },
    body: JSON.stringify({ query, ...(variables ? { variables } : {}) }),
    signal: options?.signal,
    cache: "no-store",
  });
  const payload = (await res.json().catch(() => ({}))) as AuthoringGraphQLResponse<T>;
  if (!res.ok || payload.errors?.length) {
    const message = payload.errors?.[0]?.message || `GraphQL request failed (${res.status})`;
    throw new Error(message);
  }
  if (!payload.data) {
    throw new Error("GraphQL response contained no data.");
  }
  return payload.data;
}
