/**
 * @jest-environment node
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import {
  AcceptAuthoringShareLinkDocument,
  AuthoringAllSharesDocument,
  AuthoringConversationDocument,
  AuthoringThreadEventsDocument,
  AuthoringThreadSharingDocument,
  DeleteAuthoringMessageDocument,
  InviteAuthoringCollaboratorDocument,
  RemoveAuthoringCollaboratorDocument,
  ResolveAuthoringShareLinkDocument,
  RevokeAuthoringShareLinkDocument,
  RewindAuthoringThreadDocument,
  SendAuthoringChatMessageDocument,
  UpsertAuthoringShareLinkDocument,
} from "../../__generated__/client";
import { createApolloClientWithDispose } from "../../lib/apollo";
import {
  createAuthoringAgentGraphQLSchema,
  createAuthoringGraphQLHttpHandler,
  createAuthoringGraphQLWsServer,
} from "../../server/authoring/graphql-subgraph";
import { InMemoryOpenFgaClient } from "../../server/authoring/openfga-client";
import { AuthoringSharingService } from "../../server/authoring/sharing-service";

const TOKENS: Record<string, string> = {
  "tok-owner": "owner-a",
  "tok-editor": "editor-b",
  "tok-viewer": "viewer-c",
  "tok-stranger": "stranger-d",
  "tok-guest": "guest_1798672",
};

describe("OpenFGA Conversation & Artifact Sharing, Sandbox Isolation, and Delete/Rewind Integration", () => {
  test("enforces full zero-trust role matrix, per-user sandbox isolation, live delete/rewind events, and artifact sharing", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    sharing.registerProfile("owner-a", "alice", "Alice Designer");
    sharing.registerProfile("editor-b", "bob", "Bob Collaborator");
    sharing.registerProfile("viewer-c", "carol", "Carol Reviewer");

    const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const threadId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const siblingThreadId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: "owner-a",
      title: "Alley Lookout Set",
    });
    await sharing.registerThreadOwnership({
      projectId,
      threadId: siblingThreadId,
      ownerSub: "owner-a",
      title: "Private Secret Thread",
    });

    let storedMessages = [
      {
        id: "m-1",
        threadId,
        projectId,
        authorSub: "owner-a",
        role: "user" as const,
        partsJson: [{ type: "text", text: "Design Alley Lookout" }],
        status: "COMPLETE" as const,
        createdAt: "2026-12-28T00:00:01Z",
      },
      {
        id: "m-2",
        threadId,
        projectId,
        authorSub: "owner-a",
        role: "assistant" as const,
        partsJson: [{ type: "text", text: "Here is Alley Lookout." }],
        status: "COMPLETE" as const,
        createdAt: "2026-12-28T00:00:02Z",
      },
      {
        id: "m-3",
        threadId,
        projectId,
        authorSub: "editor-b",
        role: "user" as const,
        partsJson: [{ type: "text", text: "Make it 3/3" }],
        status: "COMPLETE" as const,
        createdAt: "2026-12-28T00:00:03Z",
      },
      {
        id: "m-4",
        threadId,
        projectId,
        authorSub: "editor-b",
        role: "assistant" as const,
        partsJson: [{ type: "text", text: "Updated to 3/3." }],
        status: "COMPLETE" as const,
        createdAt: "2026-12-28T00:00:04Z",
      },
    ];

    const launchedSandboxOwners: string[] = [];

    const schema = createAuthoringAgentGraphQLSchema({
      sharingService: sharing,
      createDataClient: () => ({
        canReadThread: async () => false,
        getThreadMessages: async (tid: string) =>
          tid === threadId ? [...storedMessages] : [],
        upsertChatMessage: async () => ({ id: "saved" } as never),
      }),
      launchChatTurnFn: async ({ auth, threadId: tid }) => {
        // Zero-trust sandbox isolation: must always execute under the acting caller's userSub!
        launchedSandboxOwners.push(auth.userSub);
        return { threadId: tid ?? threadId, messageId: `run-by-${auth.userSub}` };
      },
      deleteOrRewindMessagesFn: async ({ threadId: tid, messageId, rewind }) => {
        const idx = storedMessages.findIndex((m) => m.id === messageId && m.threadId === tid);
        if (idx < 0) return [];
        if (rewind) {
          const removed = storedMessages.slice(idx).map((m) => m.id);
          storedMessages = storedMessages.slice(0, idx);
          return removed;
        }
        storedMessages = storedMessages.filter((m) => m.id !== messageId);
        return [messageId];
      },
    });

    const authFromRequest = async (req: http.IncomingMessage) => {
      const raw = String(req.headers.authorization ?? "");
      const token = raw.replace(/^Bearer\s+/i, "").trim();
      const sub = TOKENS[token];
      return sub
        ? {
            userSub: sub,
            accessToken: token,
            username: sub,
            isGuest: sub.startsWith("guest_"),
          }
        : null;
    };

    const handler = createAuthoringGraphQLHttpHandler(schema, authFromRequest);
    const { wss, dispose } = createAuthoringGraphQLWsServer(schema, authFromRequest);
    const server = http.createServer((req, res) => void handler(req, res));
    server.on("upgrade", (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const httpUrl = `http://127.0.0.1:${port}/graphql`;
    const wsUrl = `ws://127.0.0.1:${port}/subscriptions`;

    const mkClient = (token: string | null) =>
      createApolloClientWithDispose({ current: token }, { httpUri: httpUrl, wsUri: wsUrl, webSocketImpl: WebSocket });

    const owner = mkClient("tok-owner");
    const editor = mkClient("tok-editor");
    const viewer = mkClient("tok-viewer");
    const stranger = mkClient("tok-stranger");
    const anon = mkClient(null);

    try {
      // 1. Invite Bob as EDITOR and Carol as VIEWER on threadId (NOT siblingThreadId!)
      const invited = await owner.client.mutate({
        mutation: InviteAuthoringCollaboratorDocument,
        variables: {
          input: {
            projectId,
            threadId,
            targetUserSub: "editor-b",
            targetUsername: "bob",
            targetDisplayName: "Bob Collaborator",
            role: "EDITOR",
          },
        },
      });
      expect(invited.data?.inviteAuthoringCollaborator.participants).toHaveLength(2);

      await owner.client.mutate({
        mutation: InviteAuthoringCollaboratorDocument,
        variables: {
          input: {
            projectId,
            threadId,
            targetUserSub: "viewer-c",
            targetUsername: "carol",
            targetDisplayName: "Carol Reviewer",
            role: "VIEWER",
          },
        },
      });

      // 2. Role matrix: Owner, Editor, Viewer read threadId; Stranger & Sibling thread blocked!
      const editorConv = await editor.client.query({
        query: AuthoringConversationDocument,
        variables: { threadId },
        fetchPolicy: "network-only",
      });
      expect(editorConv.data?.authoringConversation.accessRole).toBe("EDITOR");
      expect(editorConv.data?.authoringConversation.canEdit).toBe(true);
      expect(editorConv.data?.authoringConversation.canManageSharing).toBe(false);
      expect(editorConv.data?.authoringConversation.participants).toHaveLength(3);

      const viewerConv = await viewer.client.query({
        query: AuthoringConversationDocument,
        variables: { threadId },
        fetchPolicy: "network-only",
      });
      expect(viewerConv.data?.authoringConversation.accessRole).toBe("VIEWER");
      expect(viewerConv.data?.authoringConversation.canEdit).toBe(false);

      // Cross-thread isolation: Editor B CANNOT read unshared siblingThreadId!
      await expect(
        editor.client.query({
          query: AuthoringConversationDocument,
          variables: { threadId: siblingThreadId },
          fetchPolicy: "network-only",
        })
      ).rejects.toThrow(/NOT_FOUND/i);

      // Stranger CANNOT read threadId!
      await expect(
        stranger.client.query({
          query: AuthoringConversationDocument,
          variables: { threadId },
          fetchPolicy: "network-only",
        })
      ).rejects.toThrow(/NOT_FOUND/i);

      // 3. Viewer CANNOT send messages, invite, delete, or rewind
      await expect(
        viewer.client.mutate({
          mutation: SendAuthoringChatMessageDocument,
          variables: {
            input: {
              projectId,
              threadId,
              messagesJson: JSON.stringify([{ id: "v1", role: "user", parts: [{ type: "text", text: "hi" }] }]),
            },
          },
        })
      ).rejects.toThrow(/FORBIDDEN/i);

      await expect(
        viewer.client.mutate({
          mutation: DeleteAuthoringMessageDocument,
          variables: { threadId, messageId: "m-2" },
        })
      ).rejects.toThrow(/FORBIDDEN/i);

      // 4. Editor CAN send messages, and sandbox ALWAYS executes under editor-b (NEVER owner-a!)
      const editorSend = await editor.client.mutate({
        mutation: SendAuthoringChatMessageDocument,
        variables: {
          input: {
            projectId,
            threadId,
            messagesJson: JSON.stringify([{ id: "e1", role: "user", parts: [{ type: "text", text: "Buff to 4/4" }] }]),
          },
        },
      });
      expect(editorSend.data?.sendAuthoringChatMessage.messageId).toBe("run-by-editor-b");
      expect(launchedSandboxOwners).toEqual(["editor-b"]);

      // Editor CAN delete own message (m-4), CANNOT delete Owner's message (m-2), CANNOT rewind
      await expect(
        editor.client.mutate({
          mutation: DeleteAuthoringMessageDocument,
          variables: { threadId, messageId: "m-2" },
        })
      ).rejects.toThrow(/FORBIDDEN/i);
      await expect(
        editor.client.mutate({
          mutation: RewindAuthoringThreadDocument,
          variables: { threadId, messageId: "m-2" },
        })
      ).rejects.toThrow(/FORBIDDEN/i);

      // 5. Subscribe Viewer to live authoringThreadEvents over GraphQLWsLink & verify Delete + Rewind broadcasts!
      const receivedEvents: Array<{ type: string; removedMessageIds: string[] }> = [];
      const subPromise = new Promise<void>((resolve) => {
        const sub = viewer.client
          .subscribe({
            query: AuthoringThreadEventsDocument,
            variables: { threadId },
          })
          .subscribe({
            next: (payload) => {
              const evt = payload.data?.authoringThreadEvents;
              if (evt) {
                receivedEvents.push({ type: evt.type, removedMessageIds: [...evt.removedMessageIds] });
                if (receivedEvents.length >= 2) {
                  sub.unsubscribe();
                  resolve();
                }
              }
            },
          });
      });
      // Allow WS subscription handshake to settle
      await new Promise((r) => setTimeout(r, 80));

      // Editor deletes their own message m-4
      const delRes = await editor.client.mutate({
        mutation: DeleteAuthoringMessageDocument,
        variables: { threadId, messageId: "m-4" },
      });
      expect(delRes.data?.deleteAuthoringMessage).toEqual(["m-4"]);

      // Owner rewinds thread to before m-2 (removes m-2 and m-3)
      const rewindRes = await owner.client.mutate({
        mutation: RewindAuthoringThreadDocument,
        variables: { threadId, messageId: "m-2" },
      });
      expect(rewindRes.data?.rewindAuthoringThread).toEqual(["m-2", "m-3"]);

      await subPromise;
      expect(receivedEvents.map((e) => e.type)).toEqual(["MESSAGE_DELETED", "THREAD_REWOUND"]);
      expect(receivedEvents[0].removedMessageIds).toEqual(["m-4"]);
      expect(receivedEvents[1].removedMessageIds).toEqual(["m-2", "m-3"]);

      // 6. Single-issuer OpenFGA invite:<uuid> + Keycloak Guest JWT redemption + revocation + authoringAllShares
      const threadLink = await owner.client.mutate({
        mutation: UpsertAuthoringShareLinkDocument,
        variables: {
          input: {
            scope: "THREAD",
            projectId,
            threadId,
            title: "Alley Lookout Set",
            role: "VIEWER",
            requiresAuth: false,
          },
        },
      });
      const inviteId = threadLink.data!.upsertAuthoringShareLink.id;
      expect(inviteId).toMatch(/^[0-9a-f-]{36}$/i);

      // Unauthenticated crawler resolves invite landing metadata without minting a guest account,
      // and is rejected with UNAUTHENTICATED if attempting to read conversation messages without a Keycloak JWT
      const resolved = await anon.client.query({
        query: ResolveAuthoringShareLinkDocument,
        variables: { inviteId },
        fetchPolicy: "network-only",
      });
      expect(resolved.data?.resolveAuthoringShareLink?.role).toBe("VIEWER");
      await expect(
        anon.client.query({
          query: AuthoringConversationDocument,
          variables: { threadId },
          fetchPolicy: "network-only",
        })
      ).rejects.toThrow(/UNAUTHENTICATED/i);

      // Keycloak Guest (guest_1798672) cannot view thread BEFORE redeeming invite:<uuid>
      const guest = mkClient("tok-guest");
      try {
        await expect(
          guest.client.query({
            query: AuthoringConversationDocument,
            variables: { threadId },
            fetchPolicy: "network-only",
          })
        ).rejects.toThrow(/NOT_FOUND/i);

        // Guest redeems invite:<uuid> -> reads conversation read-only with NO shareToken param, and cannot send messages!
        await guest.client.mutate({
          mutation: AcceptAuthoringShareLinkDocument,
          variables: { inviteId },
        });
        const guestConv = await guest.client.query({
          query: AuthoringConversationDocument,
          variables: { threadId },
          fetchPolicy: "network-only",
        });
        expect(guestConv.data?.authoringConversation.canEdit).toBe(false);
        expect(guestConv.data?.authoringConversation.accessRole).toBe("VIEWER");

        await expect(
          guest.client.mutate({
            mutation: SendAuthoringChatMessageDocument,
            variables: {
              input: {
                projectId,
                threadId,
                messagesJson: JSON.stringify([{ role: "user", content: "guest write attempt" }]),
              },
            },
          })
        ).rejects.toThrow(/FORBIDDEN/i);

        // Create individual artifact share link
        const artifactLink = await owner.client.mutate({
          mutation: UpsertAuthoringShareLinkDocument,
          variables: {
            input: {
              scope: "ARTIFACT",
              projectId,
              threadId,
              artifactKey: "minion_alley_lookout",
              artifactKind: "CARD",
              title: "Alley Lookout",
              role: "VIEWER",
              requiresAuth: false,
            },
          },
        });
        expect(artifactLink.data?.upsertAuthoringShareLink.scope).toBe("ARTIFACT");

        // Owner sees both in authoringAllShares; Editor sees threadId in sharedWithMe
        const ownerShares = await owner.client.query({
          query: AuthoringAllSharesDocument,
          fetchPolicy: "network-only",
        });
        expect(ownerShares.data?.authoringAllShares.owned.map((o) => o.scope).sort()).toEqual([
          "ARTIFACT",
          "THREAD",
        ]);

        const editorShares = await editor.client.query({
          query: AuthoringAllSharesDocument,
          fetchPolicy: "network-only",
        });
        expect(editorShares.data?.authoringAllShares.sharedWithMe).toHaveLength(1);
        expect(editorShares.data?.authoringAllShares.sharedWithMe[0].role).toBe("EDITOR");

        // Revoking thread invite immediately cuts off Guest while directly invited viewer-c and editor-b retain access!
        await owner.client.mutate({
          mutation: RevokeAuthoringShareLinkDocument,
          variables: { linkId: inviteId },
        });
        await expect(
          guest.client.query({
            query: AuthoringConversationDocument,
            variables: { threadId },
            fetchPolicy: "network-only",
          })
        ).rejects.toThrow(/NOT_FOUND/i);
        const directViewerConv = await viewer.client.query({
          query: AuthoringConversationDocument,
          variables: { threadId },
          fetchPolicy: "network-only",
        });
        expect(directViewerConv.data?.authoringConversation.accessRole).toBe("VIEWER");

        // Removing collaborator immediately revokes their access
        await owner.client.mutate({
          mutation: RemoveAuthoringCollaboratorDocument,
          variables: { threadId, userSub: "editor-b" },
        });
        await expect(
          editor.client.query({
            query: AuthoringConversationDocument,
            variables: { threadId },
            fetchPolicy: "network-only",
          })
        ).rejects.toThrow(/NOT_FOUND/i);

        // EDITOR invite rejects Keycloak Guest (FORBIDDEN) and grants EDITOR to full signed-in stranger-d
        const edLink = await owner.client.mutate({
          mutation: UpsertAuthoringShareLinkDocument,
          variables: {
            input: {
              scope: "THREAD",
              projectId,
              threadId,
              title: "Alley Lookout Set",
              role: "EDITOR",
              requiresAuth: true,
            },
          },
        });
        const edInviteId = edLink.data!.upsertAuthoringShareLink.id;
        await expect(
          guest.client.mutate({
            mutation: AcceptAuthoringShareLinkDocument,
            variables: { inviteId: edInviteId },
          })
        ).rejects.toThrow(/FORBIDDEN/i);

        await stranger.client.mutate({
          mutation: AcceptAuthoringShareLinkDocument,
          variables: { inviteId: edInviteId },
        });
        const strangerSharing = await owner.client.query({
          query: AuthoringThreadSharingDocument,
          variables: { threadId },
          fetchPolicy: "network-only",
        });
        expect(
          strangerSharing.data?.authoringThreadSharing.participants.some(
            (p) => p.userSub === "stranger-d" && p.role === "EDITOR"
          )
        ).toBe(true);
      } finally {
        guest.dispose();
      }
    } finally {
      owner.dispose();
      editor.dispose();
      viewer.dispose();
      stranger.dispose();
      anon.dispose();
      await dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
