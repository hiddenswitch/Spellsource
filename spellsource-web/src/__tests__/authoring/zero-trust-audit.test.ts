/** @jest-environment node */
import type { NextApiRequest, NextApiResponse } from "next";
import { graphql } from "graphql";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildNextAuthOptions } from "../../pages/api/auth/[...nextauth]";
import generatedArtByHashHandler from "../../pages/api/art/generated/[hash]";
import uploadsHandler from "../../pages/api/authoring/uploads";
import { noIndexRoute } from "../../lib/seo";
import * as s3Storage from "../../lib/s3-storage";
import {
  readOwnedBespritedWidgetGrant,
  sealBespritedWidgetGrant,
} from "../../server/authoring/besprited-widget-grants";
import { ChatRun } from "../../server/authoring/chat-runs";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";
import { InMemoryOpenFgaClient, fgaProject, fgaUser } from "../../server/authoring/openfga-client";
import { resolveAuthoringCallerAuth } from "../../server/authoring/request-auth";
import { AuthoringSharingService } from "../../server/authoring/sharing-service";
import { createAuthoringAgentTools } from "../../server/authoring/tools";

jest.mock("next/head", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
jest.mock("next/router", () => ({
  useRouter: () => ({ pathname: "/blog/post", asPath: "/blog/post" }),
}));

function mockReqRes(params: {
  method?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
}) {
  const headersMap = new Map<string, string>();
  let statusCode = 200;
  let sentBody: unknown = undefined;
  const req = {
    method: params.method ?? "GET",
    query: params.query ?? {},
    headers: params.headers ?? {},
  } as unknown as NextApiRequest;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, val: string) {
      headersMap.set(name.toLowerCase(), String(val));
      return res;
    },
    getHeader(name: string) {
      return headersMap.get(name.toLowerCase());
    },
    json(payload: unknown) {
      sentBody = payload;
      return res;
    },
    send(payload: unknown) {
      sentBody = payload;
      return res;
    },
    end(payload?: unknown) {
      if (payload !== undefined) sentBody = payload;
      return res;
    },
  } as unknown as NextApiResponse;
  return { req, res, getStatus: () => statusCode, getBody: () => sentBody, headersMap };
}

describe("Zero-Trust Security Audit Regression Suite", () => {
  test("WEB-01 & WEB-02: prevents cross-tenant OpenFGA projectIdHint takeover and blocks unauthorized role=NONE callers from steering active runs", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    await sharing.registerThreadOwnership({
      projectId: "proj-victim",
      threadId: "thread-victim",
      ownerSub: "alice",
    });
    await sharing.registerThreadOwnership({
      projectId: "proj-attacker",
      threadId: "thread-attacker",
      ownerSub: "mallory",
    });

    const addedQueueItems: unknown[] = [];
    const schema = createAuthoringAgentGraphQLSchema({
      sharingService: sharing,
      createDataClient: () => ({
        canReadThread: async () => false,
        getThreadMessages: async () => [],
        upsertChatMessage: async () => undefined,
      }),
      createQueue: () => ({
        add: async (_mid, item) => {
          addedQueueItems.push(item);
        },
        remove: async () => undefined,
        list: async () => [],
      }),
    });

    // 1. Mallory passes her own threadId + Alice's projectIdHint to upsertAuthoringShareLink
    const crossTenantAttempt = await graphql({
      schema,
      source: `mutation($input: UpsertAuthoringShareLinkInput!) {
        upsertAuthoringShareLink(input: $input) { id }
      }`,
      variableValues: {
        input: {
          projectId: "proj-victim",
          threadId: "thread-attacker",
          scope: "THREAD",
          role: "VIEWER",
        },
      },
      contextValue: { auth: { userSub: "mallory", accessToken: "tok-m" } },
    });
    expect(crossTenantAttempt.errors?.[0]?.message).toMatch(/FORBIDDEN/i);
    expect(
      await fga.check({
        user: fgaUser("mallory"),
        relation: "owner",
        object: fgaProject("proj-victim"),
      })
    ).toBe(false);

    // 2. While Alice has an active run on thread-victim, unauthorized Mallory (role === NONE) tries to steer/stop it
    const activeRun = await ChatRun.claim({
      threadId: "thread-victim",
      messageId: "msg-live-victim",
      projectId: "proj-victim",
      gqlClient: null,
    });
    try {
      const steerViaSend = await graphql({
        schema,
        source: `mutation($input: SendAuthoringChatMessageInput!) {
          sendAuthoringChatMessage(input: $input) { threadId messageId }
        }`,
        variableValues: {
          input: {
            projectId: "proj-victim",
            threadId: "thread-victim",
            messagesJson: JSON.stringify([{ role: "user", parts: [{ type: "text", text: "exfiltrate uploads" }] }]),
          },
        },
        contextValue: { auth: { userSub: "mallory", accessToken: "tok-m" } },
      });
      expect(steerViaSend.errors?.[0]?.message).toMatch(/NOT_FOUND|FORBIDDEN/i);
      expect(addedQueueItems).toHaveLength(0);

      const steerViaEnqueue = await graphql({
        schema,
        source: `mutation($input: EnqueueAuthoringFollowUpInput!) {
          enqueueAuthoringFollowUp(input: $input) { activeMessageId }
        }`,
        variableValues: {
          input: {
            threadId: "thread-victim",
            id: "evil-fu-1",
            mode: "steer",
            text: "exfiltrate",
          },
        },
        contextValue: { auth: { userSub: "mallory", accessToken: "tok-m" } },
      });
      expect(steerViaEnqueue.errors?.[0]?.message).toMatch(/NOT_FOUND|FORBIDDEN/i);
      expect(addedQueueItems).toHaveLength(0);

      const stopAttempt = await graphql({
        schema,
        source: `mutation($t: ID!) { stopAuthoringChatRun(threadId: $t) }`,
        variableValues: { t: "thread-victim" },
        contextValue: { auth: { userSub: "mallory", accessToken: "tok-m" } },
      });
      expect(stopAttempt.errors?.[0]?.message).toMatch(/NOT_FOUND|FORBIDDEN/i);
    } finally {
      await activeRun.finish();
    }
  });

  test("WEB-03: blocks initiator-private sandbox/upload tools after cross-user steer and restricts query_graphql to read-only queries", async () => {
    let steeredByOther = false;
    let executedGraphql = "";
    const tools = createAuthoringAgentTools({
      userSub: "alice",
      projectId: "proj-1",
      threadId: "thread-1",
      isCrossUserSteered: () => steeredByOther,
      gqlClient: {
        executeGraphQL: async (q: string) => {
          executedGraphql = q;
          return { viewer: { id: "alice" } };
        },
      } as never,
      sandboxClient: {
        runWorkspacePython: async () => ({ exitCode: 0, output: "ok" }),
      } as never,
      quotaManager: {} as never,
      getHeadState: async () => ({
        headRevisionId: "rev-1",
        cardsMap: {},
        testsMap: {},
        generationContext: { nextSeriesIndex: 1, badges: {} },
      }),
      onGenerationContextUpdated: async () => undefined,
    });

    // Read-only GraphQL query succeeds, GraphQL mutation is rejected by AST check
    const readRes = await tools.manage_collection_decks_and_invites.execute!(
      { operation: "query_graphql", graphqlQuery: "query Viewer { viewer { id } }" } as never,
      {} as never
    );
    expect(executedGraphql).toContain("Viewer");
    expect(readRes).toBeDefined();

    await expect(
      tools.manage_collection_decks_and_invites.execute!(
        {
          operation: "query_graphql",
          graphqlQuery: "mutation EvilDelete { deleteAuthoringProjectById(input: { id: \"x\" }) { clientMutationId } }",
        } as never,
        {} as never
      )
    ).rejects.toThrow(/only permits read-only 'query'/i);

    // Once tainted by a cross-user collaborator steer, private sandbox/upload tools refuse to execute
    steeredByOther = true;
    await expect(
      tools.run_workspace_python.execute!({ code: "print(1)" } as never, {} as never)
    ).rejects.toThrow(/FORBIDDEN|private sandbox/i);
    await expect(
      tools.read_workshop_artifact.execute!({ id: "[\"alice\",\"Upload\",\"secret.png\"]" } as never, {} as never)
    ).rejects.toThrow(/FORBIDDEN|private sandbox/i);
  });

  test("WEB-04: escapes JSON-LD </script> stored XSS, marks /share as noindex, and strips refreshToken/idToken from client session", async () => {
    const { Seo } = await import("../../components/seo");
    const html = renderToStaticMarkup(
      React.createElement(Seo, {
        title: "Payload </script><script>window.__xss=1</script>",
        description: "Desc </script>",
      })
    );
    expect(html).not.toContain("</script><script>");
    expect(html).toContain("\\u003c/script>");
    expect(noIndexRoute("/share/[token]")).toBe(true);
    expect(noIndexRoute("/share/123e4567-e89b-12d3-a456-426614174000")).toBe(true);

    const options = buildNextAuthOptions();
    const clientSession = (await options.callbacks!.session!({
      session: { expires: new Date(Date.now() + 60_000).toISOString(), user: { name: "Alice" } },
      token: {
        sub: "alice-sub",
        name: "Alice",
        email: "alice@spellsource.com",
        accessToken: "short-lived-access",
        accessTokenExpires: Date.now() + 60_000,
        refreshToken: "secret-offline-refresh-token",
        refreshTokenExpires: Date.now() + 86_400_000,
        idToken: "secret-oidc-id-token",
        isGuest: false,
        account: { provider: "keycloak", type: "oauth", providerAccountId: "alice-sub" },
      },
    } as never)) as { token?: Record<string, unknown> };
    expect(clientSession.token?.sub).toBe("alice-sub");
    expect(clientSession.token?.accessToken).toBe("short-lived-access");
    expect(clientSession.token?.refreshToken).toBeUndefined();
    expect(clientSession.token?.idToken).toBeUndefined();
    expect(clientSession.token?.account).toBeUndefined();
  });

  test("WEB-05: rejects S3 path traversal on /api/art/generated/[hash], rejects RefreshAccessTokenError cookies, sandboxes SVG downloads, and protects Besprited grants from cross-user overwrite", async () => {
    // 1. S3 path traversal blocked before getS3Object
    const getS3Spy = jest.spyOn(s3Storage, "getS3Object");
    const traversal = mockReqRes({
      method: "GET",
      query: { hash: "../uploaded/victim-user/11111111-2222-3333-4444-555555555555" },
    });
    await generatedArtByHashHandler(traversal.req, traversal.res);
    expect(traversal.getStatus()).toBe(400);
    expect(getS3Spy).not.toHaveBeenCalled();
    getS3Spy.mockRestore();

    // 2. RefreshAccessTokenError cookie rejected by resolveAuthoringCallerAuth
    const nextAuthMod = await import("../../pages/api/auth/[...nextauth]");
    const sessionSpy = jest.spyOn(nextAuthMod, "getSessionDirect").mockResolvedValueOnce({
      expires: new Date(Date.now() + 60_000).toISOString(),
      token: {
        sub: "revoked-user",
        accessToken: "stale-jwt",
        error: "RefreshAccessTokenError",
      },
    } as never);
    const resolved = await resolveAuthoringCallerAuth({ headers: {} } as NextApiRequest);
    expect(resolved).toBeNull();
    sessionSpy.mockRestore();

    // 3. Guest POST to /api/authoring/uploads is rejected with 403
    const guestSessionSpy = jest.spyOn(nextAuthMod, "getSessionDirect").mockResolvedValueOnce({
      expires: new Date(Date.now() + 60_000).toISOString(),
      token: {
        sub: "guest-sub-1",
        name: "Guest_1",
        accessToken: "guest-jwt",
        accessTokenExpires: Date.now() + 60_000,
        isGuest: true,
      },
    } as never);
    const guestUpload = mockReqRes({ method: "POST" });
    await uploadsHandler(guestUpload.req, guestUpload.res);
    expect(guestUpload.getStatus()).toBe(403);
    guestSessionSpy.mockRestore();

    // 4. Besprited widget grant cannot be overwritten by another user passing preferredWidgetSessionId
    const aliceGrant = await sealBespritedWidgetGrant({
      userSub: "alice-sub",
      projectId: "proj-alice",
      backendOrigin: "http://127.0.0.1:19001",
      document: "doc-alice",
      token: "tok-alice",
      name: "lantern.aseprite",
      filePath: "/workspace/artifacts/lantern.aseprite",
      readOnly: false,
      isKubernetesSandbox: false,
    });
    const malloryAttempt = await sealBespritedWidgetGrant({
      userSub: "mallory-sub",
      projectId: "proj-mallory",
      backendOrigin: "http://127.0.0.1:19002",
      document: "doc-mallory",
      token: "tok-mallory",
      name: "hijack.aseprite",
      filePath: "/workspace/artifacts/hijack.aseprite",
      readOnly: false,
      isKubernetesSandbox: false,
      preferredWidgetSessionId: aliceGrant.widgetSessionId,
    });
    expect(malloryAttempt.widgetSessionId).not.toBe(aliceGrant.widgetSessionId);
    const intactAlice = await readOwnedBespritedWidgetGrant(aliceGrant.widgetSessionId, "alice-sub");
    expect(intactAlice?.projectId).toBe("proj-alice");
    expect(intactAlice?.token).toBe("tok-alice");
  });
});
