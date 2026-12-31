import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { gql } from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";
import {
  createApolloClientWithDispose,
  decodeJwtExpiryMs,
  isJwtExpiringSoon,
} from "../../lib/apollo";
import ConversationWorkspace from "../../components/authoring/ConversationWorkspace";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const mockSignIn = jest.fn();
const mockUpdateSession = jest.fn();
let mockSessionState: {
  data: {
    user?: { name?: string };
    token?: {
      sub?: string;
      accessToken?: string;
      error?: string;
      isGuest?: boolean;
    };
  } | null;
  status: "authenticated" | "unauthenticated" | "loading";
} = {
  data: null,
  status: "unauthenticated",
};

jest.mock("next-auth/react", () => ({
  useSession: () => ({
    ...mockSessionState,
    update: mockUpdateSession,
  }),
  getSession: jest.fn(),
  signIn: (...args: unknown[]) => mockSignIn(...args),
}));

jest.mock("next/router", () => ({
  useRouter: () => ({
    pathname: "/authoring",
    asPath: "/authoring",
    query: {},
    isReady: true,
    push: jest.fn(),
    replace: jest.fn(),
  }),
}));

function makeUnsignedJwt(expEpochSeconds: number, sub = "user-retry-1"): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString(
    "base64url"
  );
  const payload = Buffer.from(JSON.stringify({ sub, exp: expEpochSeconds })).toString(
    "base64url"
  );
  return `${header}.${payload}.sig`;
}

function readHeader(headers: RequestInit["headers"], target: string): string {
  if (!headers) return "";
  const lower = target.toLowerCase();
  if (typeof (headers as { get?: unknown }).get === "function") {
    return ((headers as { get: (k: string) => string | null }).get(target) ?? "");
  }
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === lower);
    return found?.[1] ?? "";
  }
  for (const [k, v] of Object.entries(headers as Record<string, string>)) {
    if (k.toLowerCase() === lower) return String(v ?? "");
  }
  return "";
}

function mockJsonResponse(payload: unknown, status = 200): Response {
  const serialized = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-type" ? "application/json" : null,
    },
    text: async () => serialized,
    json: async () => payload,
  } as unknown as Response;
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  expect(predicate()).toBe(true);
}

describe("Authoring NextAuth token refresh, Apollo authRetryLink, and Retry recovery", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    mockSessionState = { data: null, status: "unauthenticated" };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
  });

  it("proactively refreshes expiring JWTs before GraphQL requests and transparently retries UNAUTHENTICATED responses", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const expiringJwt = makeUnsignedJwt(nowSec + 15);
    const validJwt = makeUnsignedJwt(nowSec + 300);
    expect(decodeJwtExpiryMs(expiringJwt)).toBe((nowSec + 15) * 1000);
    expect(isJwtExpiringSoon(expiringJwt, 45_000)).toBe(true);
    expect(isJwtExpiringSoon(validJwt, 45_000)).toBe(false);

    // 1. Pre-flight proactive refresh (single-flight across parallel requests)
    const tokenRef = { current: expiringJwt as string | null };
    const refreshFn = jest.fn(async () => validJwt);
    const seenAuthHeaders: string[] = [];
    const fetchMock: typeof fetch = jest.fn(async (_uri, init) => {
      seenAuthHeaders.push(readHeader(init?.headers, "authorization"));
      return mockJsonResponse({
        data: {
          authoringConversations: [
            { __typename: "AuthoringThreadSummary", id: "t-1" },
          ],
        },
      });
    }) as unknown as typeof fetch;

    const { client, dispose } = createApolloClientWithDispose(tokenRef, {
      httpUri: "http://127.0.0.1:5678/graphql",
      fetchImpl: fetchMock,
      refreshAccessToken: refreshFn,
    });

    const TEST_QUERY_A = gql`
      query TestAuthoringConvsA {
        authoringConversations {
          id
        }
      }
    `;
    const TEST_QUERY_B = gql`
      query TestAuthoringConvsB {
        backendVersion
      }
    `;

    try {
      const [r1, r2] = await Promise.all([
        client.query({ query: TEST_QUERY_A, fetchPolicy: "network-only" }),
        client.query({ query: TEST_QUERY_B, fetchPolicy: "network-only" }),
      ]);
      expect(refreshFn).toHaveBeenCalledTimes(1);
      expect(seenAuthHeaders).toEqual([`Bearer ${validJwt}`, `Bearer ${validJwt}`]);
      expect(r1.data).toEqual({
        authoringConversations: [
          { __typename: "AuthoringThreadSummary", id: "t-1" },
        ],
      });
      expect(r2).toBeDefined();
    } finally {
      dispose();
    }

    // 2. Reactive UNAUTHENTICATED retry when server rejects an apparently non-expiring token
    const staleServerRejectedJwt = makeUnsignedJwt(nowSec + 200);
    const rotatedJwt = makeUnsignedJwt(nowSec + 500);
    const reactiveRef = { current: staleServerRejectedJwt as string | null };
    const reactiveRefresh = jest.fn(async () => rotatedJwt);
    const reactiveCalls: string[] = [];
    const reactiveFetch: typeof fetch = jest.fn(async (_uri, init) => {
      const auth = readHeader(init?.headers, "authorization");
      reactiveCalls.push(auth);
      if (auth === `Bearer ${staleServerRejectedJwt}`) {
        return mockJsonResponse({
          data: null,
          errors: [
            {
              message: "Invalid or expired authentication token",
              extensions: { code: "UNAUTHENTICATED" },
            },
          ],
        });
      }
      return mockJsonResponse({
        data: {
          authoringConversations: [
            { __typename: "AuthoringThreadSummary", id: "t-recovered" },
          ],
        },
      });
    }) as unknown as typeof fetch;

    const reactiveConn = createApolloClientWithDispose(reactiveRef, {
      httpUri: "http://127.0.0.1:5678/graphql",
      fetchImpl: reactiveFetch,
      refreshAccessToken: reactiveRefresh,
    });
    try {
      const recovered = await reactiveConn.client.query({
        query: TEST_QUERY_A,
        fetchPolicy: "network-only",
      });
      expect(reactiveRefresh).toHaveBeenCalledTimes(1);
      expect(reactiveCalls).toEqual([
        `Bearer ${staleServerRejectedJwt}`,
        `Bearer ${rotatedJwt}`,
      ]);
      expect(recovered.data).toEqual({
        authoringConversations: [
          { __typename: "AuthoringThreadSummary", id: "t-recovered" },
        ],
      });
    } finally {
      reactiveConn.dispose();
    }
  });

  it("pressing Retry on 'Could not load conversations.' refreshes the NextAuth session, reloads conversations, and clears the alert", async () => {
    const tokenRef = { current: "expired-tok" as string | null };
    let backendHealthy = false;
    mockSessionState = {
      data: {
        user: { name: "Alice" },
        token: { sub: "alice-sub", accessToken: "expired-tok" },
      },
      status: "authenticated",
    };

    mockUpdateSession.mockImplementation(async () => {
      tokenRef.current = "fresh-tok";
      backendHealthy = true;
      mockSessionState = {
        data: {
          user: { name: "Alice" },
          token: { sub: "alice-sub", accessToken: "fresh-tok" },
        },
        status: "authenticated",
      };
      return mockSessionState.data;
    });

    const fetchMock: typeof fetch = jest.fn(async (_uri, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        operationName?: string;
      };
      if (body.operationName === "GetBackendVersion") {
        return mockJsonResponse({ data: { backendVersion: "0.10.55" } });
      }
      if (body.operationName === "AuthoringPendingChanges") {
        return mockJsonResponse({ data: { authoringPendingChanges: null } });
      }
      const auth = readHeader(init?.headers, "authorization");
      if (!backendHealthy || auth !== "Bearer fresh-tok") {
        return mockJsonResponse(
          { errors: [{ message: "Bad Gateway" }] },
          502
        );
      }
      return mockJsonResponse({
        data: {
          authoringConversations: [
            {
              __typename: "AuthoringThreadSummary",
              id: "thread-fixed-1",
              projectId: "proj-fixed-1",
              projectTitle: "Emerald Grove",
              title: "Jade Spark VFX",
              activeModelId: "openai-gpt-6.2-sol",
              activeMessageId: null,
              isArchived: false,
              accessRole: "OWNER",
              generationContextJson: "{}",
              createdAt: "2026-12-31T00:00:00Z",
              updatedAt: "2026-12-31T00:01:00Z",
            },
          ],
        },
      });
    }) as unknown as typeof fetch;

    const { client, dispose } = createApolloClientWithDispose(tokenRef, {
      httpUri: "http://127.0.0.1:5678/graphql",
      fetchImpl: fetchMock,
    });

    try {
      await act(async () => {
        root!.render(
          <ApolloProvider client={client}>
            <ConversationWorkspace>
              <div>Authoring Hub Child</div>
            </ConversationWorkspace>
          </ApolloProvider>
        );
      });

      await waitForCondition(() =>
        Boolean(
          host!.querySelector('[role="alert"]')?.textContent?.includes(
            "Could not load conversations."
          )
        )
      );

      const retryBtn = Array.from(host!.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === "Retry"
      );
      expect(retryBtn).toBeTruthy();

      await act(async () => {
        retryBtn!.click();
      });

      await waitForCondition(
        () =>
          mockUpdateSession.mock.calls.length === 1 &&
          !host!.querySelector('[role="alert"]') &&
          Boolean(host!.textContent?.includes("Jade Spark VFX"))
      );
    } finally {
      dispose();
    }
  });

  it("shows 'Your session expired.' with a Sign in button when NextAuth reports RefreshAccessTokenError", async () => {
    mockSessionState = {
      data: {
        user: { name: "Alice" },
        token: { sub: "alice-sub", error: "RefreshAccessTokenError" },
      },
      status: "authenticated",
    };

    const operations: string[] = [];
    const authHeaders: string[] = [];
    const fetchMock: typeof fetch = jest.fn(async (_uri, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        operationName?: string;
      };
      operations.push(body.operationName ?? "");
      const auth = readHeader(init?.headers, "authorization");
      if (auth) authHeaders.push(auth);
      return mockJsonResponse({ data: { backendVersion: "0.10.55" } });
    }) as unknown as typeof fetch;

    const { client, dispose } = createApolloClientWithDispose(
      { current: null },
      { httpUri: "http://127.0.0.1:5678/graphql", fetchImpl: fetchMock }
    );

    try {
      await act(async () => {
        root!.render(
          <ApolloProvider client={client}>
            <ConversationWorkspace>
              <div>Hub Child</div>
            </ConversationWorkspace>
          </ApolloProvider>
        );
      });

      await waitForCondition(() =>
        Boolean(
          host!.querySelector('[role="alert"]')?.textContent?.includes(
            "Your session expired."
          )
        )
      );

      const alertText = host!.querySelector('[role="alert"]')?.textContent ?? "";
      expect(alertText).not.toContain("Could not load conversations.");
      expect(operations).not.toContain("AuthoringConversations");
      expect(authHeaders).toEqual([]);

      const signInBtn = Array.from(host!.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === "Sign in"
      );
      expect(signInBtn).toBeTruthy();
      await act(async () => {
        signInBtn!.click();
      });
      expect(mockSignIn).toHaveBeenCalledWith(
        "keycloak",
        expect.objectContaining({ callbackUrl: expect.any(String) })
      );
    } finally {
      dispose();
    }
  });
});
