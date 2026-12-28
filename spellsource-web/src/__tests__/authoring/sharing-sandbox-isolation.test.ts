/**
 * @jest-environment node
 */
import type { NextApiRequest, NextApiResponse } from "next";
import { execute } from "graphql";
import { SendAuthoringChatMessageDocument } from "../../__generated__/client";
import {
  sandboxOwnerHash,
  sandboxUploadLabels,
} from "../../server/authoring/k8s-sandbox-client";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";
import { InMemoryOpenFgaClient } from "../../server/authoring/openfga-client";
import { AuthoringSharingService } from "../../server/authoring/sharing-service";
import { UserFilesError, userUploadStore } from "../../server/authoring/user-files";
import * as requestAuth from "../../server/authoring/request-auth";
import uploadsHandler from "../../pages/api/authoring/uploads";

describe("Per-User Sandbox & Private Upload Boundary Security", () => {
  const ownerSub = "11111111-1111-4111-8111-111111111111";
  const editorSub = "22222222-2222-4222-8222-222222222222";
  const viewerSub = "33333333-3333-4333-8333-333333333333";

  it("derives distinct per-user sandbox hashes and upload labels and fails closed on empty subject", () => {
    const ownerLabels = sandboxUploadLabels(ownerSub);
    const editorLabels = sandboxUploadLabels(editorSub);

    expect(ownerLabels["spellsource.appmana.com/owner-hash"]).not.toBe(
      editorLabels["spellsource.appmana.com/owner-hash"],
    );
    expect(ownerLabels["spellsource.appmana.com/upload-owner"]).toBe(ownerSub);
    expect(editorLabels["spellsource.appmana.com/upload-owner"]).toBe(editorSub);

    // Non-UUID subjects are isolated under a local-<hash> prefix so they cannot collide with Keycloak UUIDs
    const spoofLabels = sandboxUploadLabels("../" + ownerSub);
    expect(spoofLabels["spellsource.appmana.com/upload-owner"]).toMatch(/^local-[0-9a-f]{32}$/);

    expect(() => sandboxOwnerHash("")).toThrow(/Sandbox subject is required/);
  });

  it("routes shared-thread chat turns exclusively to the acting Editor's auth/sandbox and blocks Viewers", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const threadId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub,
      title: "Shared Sandbox Test",
    });
    await sharing.inviteCollaborator({
      actorSub: ownerSub,
      projectId,
      threadId,
      targetUserSub: editorSub,
      role: "EDITOR",
    });
    await sharing.inviteCollaborator({
      actorSub: ownerSub,
      projectId,
      threadId,
      targetUserSub: viewerSub,
      role: "VIEWER",
    });

    const launchedCalls: Array<{ userSub: string; accessToken: string; projectId: string; threadId: string }> = [];
    const schema = createAuthoringAgentGraphQLSchema({
      sharingService: sharing,
      launchChatTurnFn: async (params) => {
        const resolvedThreadId = params.threadId ?? threadId;
        launchedCalls.push({
          userSub: params.auth.userSub,
          accessToken: params.auth.accessToken,
          projectId: params.projectId,
          threadId: resolvedThreadId,
        });
        return { threadId: resolvedThreadId, messageId: "msg-editor-turn" };
      },
    });

    // Editor B sends a message on Owner A's shared thread -> MUST execute with Editor B's auth/sandbox, never Owner A's
    const editorRes = await execute({
      schema,
      document: SendAuthoringChatMessageDocument,
      variableValues: {
        input: {
          projectId,
          threadId,
          messagesJson: JSON.stringify([{ role: "user", parts: [{ type: "text", text: "Run gradle tests in my sandbox" }] }]),
        },
      },
      contextValue: {
        auth: { userSub: editorSub, accessToken: "tok-editor-b" },
      },
    });
    expect(editorRes.errors).toBeUndefined();
    expect(launchedCalls).toEqual([
      {
        userSub: editorSub,
        accessToken: "tok-editor-b",
        projectId,
        threadId,
      },
    ]);
    expect(launchedCalls[0].userSub).not.toBe(ownerSub);

    // Viewer C attempting to trigger a turn is rejected with FORBIDDEN and launches nothing
    const viewerRes = await execute({
      schema,
      document: SendAuthoringChatMessageDocument,
      variableValues: {
        input: {
          projectId,
          threadId,
          messagesJson: JSON.stringify([{ role: "user", parts: [{ type: "text", text: "Try to run code as viewer" }] }]),
        },
      },
      contextValue: {
        auth: { userSub: viewerSub, accessToken: "tok-viewer-c" },
      },
    });
    expect(viewerRes.errors?.[0]?.message).toMatch(/FORBIDDEN/i);
    expect(launchedCalls).toHaveLength(1);
  });

  it("blocks cross-user private upload reads and path traversal in /api/authoring/uploads", async () => {
    const prevEndpoint = process.env.AUTHORING_FILES_ENDPOINT;
    process.env.AUTHORING_FILES_ENDPOINT = "http://127.0.0.1:9";
    const authSpy = jest
      .spyOn(requestAuth, "requireAuthoringApiAuth")
      .mockResolvedValue({ userSub: editorSub, accessToken: "tok-editor-b" });

    function createMockRes() {
      let statusCode = 200;
      let payload: unknown;
      const headers: Record<string, string> = {};
      const res = {
        setHeader(k: string, v: string) {
          headers[k.toLowerCase()] = v;
        },
        status(code: number) {
          statusCode = code;
          return res;
        },
        json(body: unknown) {
          payload = body;
          return res;
        },
        send(body: unknown) {
          payload = body;
          return res;
        },
      } as unknown as NextApiResponse;
      return { res, getStatus: () => statusCode, getPayload: () => payload, headers };
    }

    try {
      // 1. Editor B requesting Owner A's private upload -> 404 (never leaks existence or bytes)
      const crossUser = createMockRes();
      await uploadsHandler(
        {
          method: "GET",
          query: {
            owner: ownerSub,
            name: `${"a".repeat(64)}-secret.png`,
          },
        } as unknown as NextApiRequest,
        crossUser.res,
      );
      expect(crossUser.getStatus()).toBe(404);
      expect(crossUser.headers["cache-control"]).toBe("private, no-store");

      // 2. Editor B attempting path traversal via ?artifact= -> 404 before any S3 network call
      const traversal = createMockRes();
      await uploadsHandler(
        {
          method: "GET",
          query: {
            artifact: `../${ownerSub}/uploads/secret.png`,
          },
        } as unknown as NextApiRequest,
        traversal.res,
      );
      expect(traversal.getStatus()).toBe(404);

      // 3. userUploadStore rejects invalid subject / empty token / path traversal fail-closed
      expect(() => userUploadStore("not-a-valid-uuid!", "tok")).toThrow(UserFilesError);
      expect(() => userUploadStore(editorSub, "")).toThrow(UserFilesError);

      const store = userUploadStore(editorSub, "tok-editor-b");
      try {
        await expect(store.getArtifact("../secret.png")).rejects.toThrow(UserFilesError);
        await expect(store.getArtifact("/etc/passwd.txt")).rejects.toThrow(UserFilesError);
        await expect(
          store.putNamedArtifact("../escape.png", Buffer.from([1, 2, 3]), "image/png"),
        ).rejects.toThrow(UserFilesError);
      } finally {
        store.close();
      }
    } finally {
      authSpy.mockRestore();
      if (prevEndpoint === undefined) delete process.env.AUTHORING_FILES_ENDPOINT;
      else process.env.AUTHORING_FILES_ENDPOINT = prevEndpoint;
    }
  });
});
