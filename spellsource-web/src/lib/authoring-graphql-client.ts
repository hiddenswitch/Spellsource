/**
 * Thin GraphQL client for Authoring Agent queries & mutations.
 * Talks exclusively to GraphQL (`/api/graphql` routed directly to `spellsource-authoring-agent`
 * or stitched via `graphql.spellsource.com/graphql`) — zero bespoke REST endpoints.
 */
export interface AuthoringGraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string }>;
}

export async function executeAuthoringGraphQL<T>(
  query: string,
  variables?: Record<string, unknown>,
  options?: { signal?: AbortSignal; endpoint?: string }
): Promise<T> {
  const endpoint = options?.endpoint || "/api/graphql";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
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
