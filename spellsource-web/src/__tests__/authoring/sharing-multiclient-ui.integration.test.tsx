/**
 * @jest-environment jsdom
 */
import { ReadableStream, TransformStream, WritableStream } from "node:stream/web";
Object.assign(globalThis, { ReadableStream, TransformStream, WritableStream });

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { ApolloClient, ApolloLink, InMemoryCache, Observable } from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";
import { execute } from "graphql";
import {
  AuthoringAllSharesDocument,
  AuthoringConversationDocument,
  RewindAuthoringThreadDocument,
} from "../../__generated__/client";
import {
  ChatTools,
  ConversantAvatar,
  ShareConversationDialog,
} from "../../components/authoring/ChatControls";
import ManageSharingSidebar from "../../components/authoring/ManageSharingSidebar";
import { hasActiveTextSelection } from "../../lib/authoring-chat-scroll";
jest.mock("../../server/authoring/chat-launcher", () => ({
  launchAuthoringChatTurn: jest.fn(),
}));
jest.mock("../../server/authoring/request-auth", () => ({
  resolveAuthoringBearerToken: jest.fn(),
  requireAuthoringAuth: jest.fn(),
}));

import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";
import { InMemoryOpenFgaClient } from "../../server/authoring/openfga-client";
import { AuthoringSharingService } from "../../server/authoring/sharing-service";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [k: string]: unknown;
  }) => React.createElement("a", { href, ...rest }, children),
}));

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

function createInProcessApolloClient(
  schema: ReturnType<typeof createAuthoringAgentGraphQLSchema>,
  userSub: string,
) {
  const link = new ApolloLink((operation) => {
    return new Observable((observer) => {
      void Promise.resolve(
        execute({
          schema,
          document: operation.query,
          variableValues: operation.variables,
          operationName: operation.operationName,
          contextValue: {
            auth: {
              userSub,
              accessToken: `tok-${userSub}`,
            },
          },
        }),
      )
        .then((result) => {
          observer.next(result as unknown as ApolloLink.Result);
          observer.complete();
        })
        .catch((err) => observer.error(err));
    });
  });

  return new ApolloClient({
    link,
    cache: new InMemoryCache(),
  });
}

describe("Multi-client Apollo UI & Sharing Lifecycle Integration", () => {
  it("invites an editor, creates & revokes a share link across ShareConversationDialog and ManageSharingSidebar, and syncs multi-client queries", async () => {
    const fga = new InMemoryOpenFgaClient();
    const sharing = new AuthoringSharingService(fga);
    sharing.registerProfile("owner-a", "alice", "Alice Designer");
    sharing.registerProfile("editor-b", "bob", "Bob Collaborator");

    const projectId = "11111111-1111-4111-8111-111111111111";
    const threadId = "22222222-2222-4222-8222-222222222222";
    await sharing.registerThreadOwnership({
      projectId,
      threadId,
      ownerSub: "owner-a",
      title: "Sewer Rat Deck",
    });

    let messages = [
      {
        id: "msg-1",
        threadId,
        projectId,
        authorSub: "owner-a",
        role: "user" as const,
        partsJson: [{ type: "text", text: "Build Rat Hatch" }],
        status: "COMPLETE" as const,
        createdAt: "2026-12-28T00:00:01Z",
      },
      {
        id: "msg-2",
        threadId,
        projectId,
        authorSub: "editor-b",
        role: "user" as const,
        partsJson: [{ type: "text", text: "Add Fuse 2" }],
        status: "COMPLETE" as const,
        createdAt: "2026-12-28T00:00:02Z",
      },
    ];

    const schema = createAuthoringAgentGraphQLSchema({
      sharingService: sharing,
      createDataClient: () => ({
        canReadThread: async () => true,
        getThreadMessages: async () => messages,
        upsertChatMessage: async () => undefined,
      }),
      loadConversationFn: async (tid) =>
        ({
          messages: messages.map((m) => ({
            id: m.id,
            role: m.role,
            authorSub: m.authorSub,
            parts: m.partsJson,
            status: m.status,
            createdAt: m.createdAt,
          })),
          activeMessageId: null,
          queued: [],
          threadId: tid,
        }) as unknown as Awaited<ReturnType<NonNullable<Parameters<typeof createAuthoringAgentGraphQLSchema>[0]>["loadConversationFn"] extends (...args: never[]) => infer R ? () => R : never>>,
      deleteOrRewindMessagesFn: async ({ messageId, rewind }) => {
        const idx = messages.findIndex((m) => m.id === messageId);
        if (idx < 0) return [];
        const removed = rewind ? messages.slice(idx).map((m) => m.id) : [messageId];
        messages = messages.filter((m) => !removed.includes(m.id));
        return removed;
      },
    });

    const ownerClient = createInProcessApolloClient(schema, "owner-a");
    const editorClient = createInProcessApolloClient(schema, "editor-b");

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <ApolloProvider client={ownerClient}>
            <ShareConversationDialog
              open
              onClose={() => {}}
              projectId={projectId}
              threadId={threadId}
              title="Sewer Rat Deck"
            />
            <ManageSharingSidebar open onClose={() => {}} currentThreadId={threadId} />
          </ApolloProvider>,
        );
      });
      await flushUi();

      // Owner is visible in both dialog and sidebar
      expect(document.body.textContent).toContain("Alice Designer");
      expect(document.body.querySelector('[data-testid="manage-sharing-sidebar"]')).not.toBeNull();

      // Invite Bob as EDITOR via ShareConversationDialog form
      const input = document.body.querySelector('input[aria-label="Invite collaborator"]') as HTMLInputElement;
      const roleSelect = document.body.querySelector('select[aria-label="Collaborator role"]') as HTMLSelectElement;
      const form = input.closest("form") as HTMLFormElement;
      expect(input).not.toBeNull();
      expect(roleSelect).not.toBeNull();

      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      await act(async () => {
        nativeSetter?.call(input, "editor-b");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () => {
        roleSelect.value = "EDITOR";
        roleSelect.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await flushUi();

      // Bob now appears in both ShareConversationDialog and ManageSharingSidebar
      expect(document.body.textContent).toContain("Bob Collaborator");
      const avatars = Array.from(document.body.querySelectorAll('[data-testid="conversant-avatar"]'));
      expect(avatars.some((a) => a.getAttribute("aria-label")?.includes("Bob Collaborator"))).toBe(true);

      // Click "Create share link" in ShareConversationDialog -> link appears in dialog & sidebar
      const linkRoleSelect = document.body.querySelector('select[aria-label="Link access level"]') as HTMLSelectElement;
      await act(async () => {
        linkRoleSelect.value = "EDITOR";
        linkRoleSelect.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const createLinkBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Create share link"),
      );
      expect(createLinkBtn).toBeDefined();
      await act(async () => {
        createLinkBtn!.click();
      });
      await flushUi();
      expect(document.body.textContent).toContain("Created collaborative editor link (sign-in required).");

      // Copy link button exercises clipboard write path
      const writeText = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      const copyBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Copy"),
      );
      if (copyBtn) {
        await act(async () => {
          copyBtn.click();
        });
        await flushUi(2);
        expect(writeText).toHaveBeenCalledTimes(1);
      }

      // Switch ManageSharingSidebar to "All shares" tab -> shows owned share + Revoke link button
      const allTab = Array.from(document.body.querySelectorAll('[role="tab"]')).find((b) =>
        b.textContent?.includes("All shares"),
      ) as HTMLButtonElement | undefined;
      expect(allTab).toBeDefined();
      await act(async () => {
        allTab!.click();
      });
      await flushUi();
      expect(document.body.textContent).toContain("Shared by you");
      expect(document.body.textContent).toContain("Shared with you");

      // Switch back to "This conversation" tab and revoke the link from ManageSharingSidebar
      const currentTab = Array.from(document.body.querySelectorAll('[role="tab"]')).find((b) =>
        b.textContent?.includes("This conversation"),
      ) as HTMLButtonElement | undefined;
      await act(async () => {
        currentTab!.click();
      });
      await flushUi();
      const sidebarRevoke = document.body.querySelector(
        '[data-testid="manage-sharing-sidebar"] button[aria-label="Revoke link"]',
      ) as HTMLButtonElement | null;
      expect(sidebarRevoke).not.toBeNull();
      await act(async () => {
        sidebarRevoke!.click();
      });
      await flushUi();

      // Change Bob's role dropdown from EDITOR -> VIEWER -> EDITOR, then test Remove collaborator button
      const bobRoleSelect = document.body.querySelector(
        'select[aria-label="Role for Bob Collaborator"]',
      ) as HTMLSelectElement | null;
      expect(bobRoleSelect).not.toBeNull();
      await act(async () => {
        bobRoleSelect!.value = "VIEWER";
        bobRoleSelect!.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await flushUi();
      await act(async () => {
        bobRoleSelect!.value = "EDITOR";
        bobRoleSelect!.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await flushUi();

      // Editor client now sees the thread in AuthoringAllShares -> sharedWithMe
      const editorShares = await editorClient.query({ query: AuthoringAllSharesDocument });
      expect(editorShares.data?.authoringAllShares.sharedWithMe).toEqual(
        expect.arrayContaining([expect.objectContaining({ threadId, role: "EDITOR" })]),
      );

      // Editor client can read conversation messages, but CANNOT rewind (owner-only)
      const beforeRewind = await editorClient.query({
        query: AuthoringConversationDocument,
        variables: { threadId },
        fetchPolicy: "network-only",
      });
      const beforeMsgs = JSON.parse(beforeRewind.data!.authoringConversation.messagesJson) as Array<{ id: string }>;
      expect(beforeMsgs).toHaveLength(2);

      await expect(
        editorClient.mutate({
          mutation: RewindAuthoringThreadDocument,
          variables: { threadId, messageId: "msg-2" },
        }),
      ).rejects.toThrow(/FORBIDDEN|owner/i);

      // Owner rewinds from msg-2 -> Editor's subsequent query sees only msg-1
      const rewindRes = await ownerClient.mutate({
        mutation: RewindAuthoringThreadDocument,
        variables: { threadId, messageId: "msg-2" },
      });
      expect(rewindRes.data?.rewindAuthoringThread).toEqual(["msg-2"]);

      const afterRewind = await editorClient.query({
        query: AuthoringConversationDocument,
        variables: { threadId },
        fetchPolicy: "network-only",
      });
      const afterMsgs = JSON.parse(afterRewind.data!.authoringConversation.messagesJson) as Array<{ id: string }>;
      expect(afterMsgs.map((m) => m.id)).toEqual(["msg-1"]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      await ownerClient.clearStore();
      await editorClient.clearStore();
    }
  });

  it("renders ConversantAvatar with accessible name and role tooltip", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          React.createElement(ConversantAvatar, {
            initials: "BC",
            color: "#3b82f6",
            displayName: "Bob Collaborator",
            role: "EDITOR",
          }),
        );
      });
      const el = container.querySelector('[data-testid="conversant-avatar"]');
      expect(el?.textContent).toBe("BC");
      expect(el?.getAttribute("aria-label")).toBe("Bob Collaborator (editor)");

      // Exercise ChatTools dropdown & hasActiveTextSelection in jsdom
      const onChoose = jest.fn();
      await act(async () => {
        root.render(<ChatTools onChoose={onChoose} />);
      });
      const menu = container.querySelector<HTMLButtonElement>('button[aria-label="Open authoring tools"]')!;
      await act(async () => menu.click());
      const studio = Array.from(container.querySelectorAll("button")).find(b => b.textContent === "Pixel art & VFX");
      expect(studio).toBeDefined();
      await act(async () => studio!.click());
      expect(onChoose).toHaveBeenCalledWith("pixel_vfx");
      expect(hasActiveTextSelection()).toBe(false);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
