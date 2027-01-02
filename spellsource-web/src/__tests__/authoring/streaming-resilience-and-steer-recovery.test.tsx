import { randomUUID as nodeRandomUUID } from "node:crypto";
import { ReadableStream as NodeReadableStream, TransformStream as NodeTransformStream } from "node:stream/web";
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from "node:util";
Object.assign(globalThis, {
  ReadableStream: globalThis.ReadableStream ?? NodeReadableStream,
  TransformStream: globalThis.TransformStream ?? NodeTransformStream,
  TextEncoder: globalThis.TextEncoder ?? NodeTextEncoder,
  TextDecoder: globalThis.TextDecoder ?? NodeTextDecoder,
});
if (globalThis.crypto && typeof globalThis.crypto.randomUUID !== "function") {
  Object.defineProperty(globalThis.crypto, "randomUUID", {
    value: nodeRandomUUID,
    configurable: true,
  });
}

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ApolloClient, ApolloLink, InMemoryCache, Observable } from "@apollo/client";
import { ApolloProvider } from "@apollo/client/react";
import type { UIMessageChunk } from "ai";

const mockAppend = jest.fn();
const mockCancelRun = jest.fn();
const mockSetText = jest.fn();
let mockComposerText = "";
let mockThreadIsRunning = false;

jest.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { token: { sub: "owner-a", accessToken: "tok-a" } },
    status: "authenticated",
    update: jest.fn(async () => null),
  }),
}));

jest.mock("@assistant-ui/react", () => ({
  useAui: () => ({
    composer: () => ({
      setText: (next: string) => {
        mockComposerText = next;
        mockSetText(next);
      },
      getState: () => ({ text: mockComposerText, attachments: [] }),
      addAttachment: jest.fn(),
      send: jest.fn(),
    }),
    thread: () => ({
      append: mockAppend,
      cancelRun: mockCancelRun,
      getState: () => ({ isRunning: mockThreadIsRunning }),
    }),
    message: () => ({ getState: () => ({ isLast: true }) }),
  }),
  useAuiState: (sel: (s: unknown) => unknown) =>
    sel({
      thread: { isRunning: mockThreadIsRunning, messages: [] },
      composer: { text: mockComposerText, attachments: [] },
      message: { id: "", isLast: true, content: [] },
    }),
  groupPartByType: () => () => [],
  SimpleImageAttachmentAdapter: class {},
  AttachmentPrimitive: {},
  AssistantRuntimeProvider: ({ children }: { children?: React.ReactNode }) => children ?? null,
  makeAssistantToolUI: () => () => null,
  ThreadPrimitive: {
    Root: "div",
    Viewport: React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
      function MockViewport(props, ref) {
        const {
          autoScroll: _a,
          scrollToBottomOnRunStart: _b,
          scrollToBottomOnInitialize: _c,
          scrollToBottomOnThreadSwitch: _d,
          ...domProps
        } = props as Record<string, unknown>;
        return <div ref={ref} {...(domProps as React.HTMLAttributes<HTMLDivElement>)} />;
      }
    ),
    Empty: "div",
    Messages: () => null,
  },
  ComposerPrimitive: {
    AttachmentDropzone: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
    Root: "form",
    Attachments: () => null,
    Input: "textarea",
    AddAttachment: "button",
    Send: "button",
  },
  MessagePrimitive: { Root: "div", Attachments: () => null, Parts: () => null, GroupedParts: () => null },
}));

jest.mock("@assistant-ui/react-ai-sdk", () => ({
  AssistantChatTransport: class {},
  useChatRuntime: () => ({}),
  useAISDKChat: () => undefined,
}));

import { GraphQLAuthoringChatTransport } from "../../lib/authoring-graphql-transport";
import { activeResponseStorage } from "../../lib/authoring-chat-connection";
import ChatPane from "../../components/authoring/ChatPane";

const obsOf = <T,>(value: T) =>
  new Observable<T>((observer) => {
    observer.next(value);
    observer.complete();
  });

async function flushPromises(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

function makeConversationPayload(threadId: string, activeMessageId: string | null) {
  return {
    __typename: "AuthoringConversationState",
    threadId,
    activeMessageId,
    messagesJson: "[]",
    accessRole: "OWNER",
    canEdit: true,
    canManageSharing: true,
    participants: [],
  };
}

describe("Long-running streaming resilience, steer recovery, and composer alert UI", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    sessionStorage.clear();
    mockAppend.mockClear();
    mockCancelRun.mockClear();
    mockSetText.mockClear();
    mockComposerText = "";
    mockThreadIsRunning = false;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  test("GraphQLAuthoringChatTransport deduplicates replayed sequence chunks across mid-stream WebSocket reconnects", async () => {
    const storage = activeResponseStorage();
    const link = new ApolloLink((operation) => {
      if (operation.operationName === "SendAuthoringChatMessage") {
        expect(JSON.parse(operation.variables.input.messagesJson)).toEqual([
          expect.objectContaining({id:"u-1", metadata:{loadHistory:true}}),
        ]);
        return obsOf({
          data: {
            sendAuthoringChatMessage: {
              __typename: "AuthoringStartedChatRun",
              threadId: "thread-1",
              messageId: "msg-1",
              status: "STREAMING",
            },
          },
        });
      }
      if (operation.operationName === "AuthoringChatStream") {
        return new Observable((observer) => {
          const emit = (sequence: number, chunk: UIMessageChunk) => {
            observer.next({
              data: {
                authoringChatStream: {
                  __typename: "AuthoringChatStreamChunk",
                  threadId: "thread-1",
                  messageId: "msg-1",
                  sequence,
                  chunkJson: JSON.stringify(chunk),
                  done: false,
                },
              },
            });
          };
          // Initial connection emits seq 1..3
          setTimeout(() => {
            emit(1, { type: "start", messageId: "msg-1" });
            emit(2, { type: "text-start", id: "txt-1" });
            emit(3, { type: "text-delta", id: "txt-1", delta: "Hello " });
            // Simulated graphql-ws reconnect replays seq 1..3 from the beginning before continuing with seq 4..6!
            emit(1, { type: "start", messageId: "msg-1" });
            emit(2, { type: "text-start", id: "txt-1" });
            emit(3, { type: "text-delta", id: "txt-1", delta: "Hello " });
            emit(4, { type: "text-delta", id: "txt-1", delta: "world!" });
            emit(5, { type: "text-end", id: "txt-1" });
            emit(6, { type: "finish" });
            observer.complete();
          }, 0);
        });
      }
      return obsOf({ data: {} });
    });

    const client = new ApolloClient({ link, cache: new InMemoryCache() });
    const transport = new GraphQLAuthoringChatTransport({
      client,
      projectId: "proj-1",
      threadId: "thread-1",
      storage,
    });

    const stream = await transport.sendMessages({
      trigger: "submit-message",
      chatId: "thread-1",
      messageId: undefined,
      messages: [
        { id:"old", role:"assistant", parts:[{type:"file",mediaType:"image/png",url:"data:image/png;base64,"+"a".repeat(300_000)}] },
        {
          id: "u-1",
          role: "user",
          parts: [{ type: "text", text: "Generate spell art and VFX" }],
        },
      ],
      abortSignal: undefined,
    });

    expect(storage.getStreamId()).toBe("msg-1");
    const reader = stream.getReader();
    const received: UIMessageChunk[] = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      received.push(value);
    }

    expect(received.map((c) => c.type)).toEqual([
      "start",
      "text-start",
      "text-delta",
      "text-delta",
      "text-end",
      "finish",
    ]);
    const combinedText = received
      .filter((c): c is Extract<UIMessageChunk, { type: "text-delta" }> => c.type === "text-delta")
      .map((c) => c.delta)
      .join("");
    expect(combinedText).toBe("Hello world!");
    expect(storage.getStreamId()).toBeNull();
  });

  test("Steer automatically recovers when server run has already ended, clearing stuck progress bar and sending user message", async () => {
    mockComposerText = "Add particle effects to all spells";
    mockThreadIsRunning = true;
    let convQueries = 0;

    const link = new ApolloLink((operation) => {
      switch (operation.operationName) {
        case "AuthoringConversation":
          convQueries += 1;
          return obsOf({
            data: {
              authoringConversation: makeConversationPayload(
                "thread-stuck",
                convQueries === 1 ? "msg-stuck-1" : null
              ),
            },
          });
        case "AuthoringFollowUps":
          return obsOf({
            data: {
              authoringFollowUps: {
                __typename: "AuthoringFollowUpQueue",
                threadId: "thread-stuck",
                activeMessageId: "msg-stuck-1",
                pending: [],
              },
            },
          });
        case "EnqueueAuthoringFollowUp":
          return new Observable((observer) => {
            observer.error(new Error("The response has ended. Send your message again."));
          });
        case "AuthoringThreadEvents":
          return new Observable(() => {});
        default:
          return obsOf({ data: {} });
      }
    });

    const client = new ApolloClient({ link, cache: new InMemoryCache() });

    await act(async () => {
      root.render(
        <ApolloProvider client={client}>
          <ChatPane
            projectId="proj-1"
            threadId="thread-stuck"
            activeThreadId="thread-stuck"
            threads={[{ id: "thread-stuck", title: "Sitcom", updatedAt: "2026-12-31T00:00:00Z" }]}
          />
        </ApolloProvider>
      );
    });
    await flushPromises();

    const steerBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "Steer"
    );
    expect(steerBtn).toBeDefined();

    await act(async () => {
      steerBtn!.click();
    });
    await flushPromises();

    expect(mockCancelRun).toHaveBeenCalledTimes(1);
    expect(convQueries).toBeGreaterThanOrEqual(2);
    expect(mockAppend).toHaveBeenCalledWith({
      role: "user",
      content: [{ type: "text", text: "Add particle effects to all spells" }],
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test("Proactive polling clears stuck activeResponse automatically when server activeMessageId becomes null", async () => {
    mockThreadIsRunning = true;
    let activeMessageId: string | null = "msg-stuck-poll";
    let convQueries = 0;

    const link = new ApolloLink((operation) => {
      if (operation.operationName === "AuthoringConversation") {
        convQueries += 1;
        return obsOf({
          data: {
            authoringConversation: makeConversationPayload("thread-poll", activeMessageId),
          },
        });
      }
      if (operation.operationName === "AuthoringFollowUps") {
        return obsOf({
          data: {
            authoringFollowUps: {
              __typename: "AuthoringFollowUpQueue",
              threadId: "thread-poll",
              activeMessageId,
              pending: [],
            },
          },
        });
      }
      if (operation.operationName === "AuthoringThreadEvents") {
        return new Observable(() => {});
      }
      return obsOf({ data: {} });
    });

    const client = new ApolloClient({ link, cache: new InMemoryCache() });

    await act(async () => {
      root.render(
        <ApolloProvider client={client}>
          <ChatPane
            projectId="proj-1"
            threadId="thread-poll"
            activeThreadId="thread-poll"
            threads={[{ id: "thread-poll", title: "Sitcom", updatedAt: "2026-12-31T00:00:00Z" }]}
          />
        </ApolloProvider>
      );
    });
    await flushPromises();
    expect(convQueries).toBe(1);

    // Server finishes the run while WebSocket missed RUN_FINISHED
    activeMessageId = null;
    await act(async () => {
      await client.refetchQueries({ include: ["AuthoringFollowUps"] });
    });
    await flushPromises();

    expect(mockCancelRun).toHaveBeenCalledTimes(1);
    expect(convQueries).toBeGreaterThanOrEqual(2);
  });

  test("Genuine follow-up errors render in a formatted composerAlert with dismiss button", async () => {
    mockComposerText = "Steer while full";
    mockThreadIsRunning = true;

    const link = new ApolloLink((operation) => {
      if (operation.operationName === "AuthoringConversation") {
        return obsOf({
          data: {
            authoringConversation: makeConversationPayload("thread-err", "msg-running-1"),
          },
        });
      }
      if (operation.operationName === "AuthoringFollowUps") {
        return obsOf({
          data: {
            authoringFollowUps: {
              __typename: "AuthoringFollowUpQueue",
              threadId: "thread-err",
              activeMessageId: "msg-running-1",
              pending: [],
            },
          },
        });
      }
      if (operation.operationName === "EnqueueAuthoringFollowUp") {
        return new Observable((observer) => {
          observer.error(new Error("Queue is temporarily full."));
        });
      }
      if (operation.operationName === "AuthoringThreadEvents") {
        return new Observable(() => {});
      }
      return obsOf({ data: {} });
    });

    const client = new ApolloClient({ link, cache: new InMemoryCache() });

    await act(async () => {
      root.render(
        <ApolloProvider client={client}>
          <ChatPane
            projectId="proj-1"
            threadId="thread-err"
            activeThreadId="thread-err"
            threads={[{ id: "thread-err", title: "Sitcom", updatedAt: "2026-12-31T00:00:00Z" }]}
          />
        </ApolloProvider>
      );
    });
    await flushPromises();

    const steerBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "Steer"
    );
    expect(steerBtn).toBeDefined();

    await act(async () => {
      steerBtn!.click();
    });
    await flushPromises();

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert!.className).toContain("composerAlert");
    expect(alert!.textContent).toContain("Queue is temporarily full.");

    const dismiss = container.querySelector('button[aria-label="Dismiss error"]') as HTMLButtonElement | null;
    expect(dismiss).not.toBeNull();
    await act(async () => {
      dismiss!.click();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});
