import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  makeAssistantToolUI,
  useAui,
} from "@assistant-ui/react";
import { AssistantChatTransport, useChatRuntime } from "@assistant-ui/react-ai-sdk";
import type { UIMessage } from "ai";
import { restoreAuthoringMessages } from "../../lib/authoring-chat-history";
import AuthoringMultimediaCard, {
  AUTHORING_MULTIMEDIA_TOOL_NAMES,
  type AuthoringMultimediaCallbacks,
} from "./AuthoringMultimediaCard";
import ConversationSwitcherBar, {
  type AuthoringChatThreadSummary,
  type AuthoringSavedProjectOption,
} from "./ConversationSwitcherBar";

export type ChatToolCallbacks = AuthoringMultimediaCallbacks;

const ChatToolCallbacksContext = createContext<ChatToolCallbacks>({});

const REGISTERED_MULTIMEDIA_TOOL_UIS = AUTHORING_MULTIMEDIA_TOOL_NAMES.map((name) =>
  makeAssistantToolUI<Record<string, unknown>, Record<string, unknown>>({
    toolName: name,
    render: ({ args, result, status, toolCallId }) => {
      const callbacks = useContext(ChatToolCallbacksContext);
      return (
        <AuthoringMultimediaCard
          toolName={name}
          toolCallId={toolCallId}
          args={args}
          result={result ?? null}
          status={status}
          {...callbacks}
        />
      );
    },
  })
);

const UniversalMultimediaFallback: React.FC<{
  toolName: string;
  toolCallId: string;
  args?: Record<string, unknown>;
  result?: unknown;
  status?: { type: string };
}> = ({ toolName, toolCallId, args, result, status }) => {
  const callbacks = useContext(ChatToolCallbacksContext);
  const typedResult =
    result && typeof result === "object" ? (result as Record<string, unknown>) : null;
  return (
    <AuthoringMultimediaCard
      toolName={toolName}
      toolCallId={toolCallId}
      args={args}
      result={typedResult}
      status={status}
      {...callbacks}
    />
  );
};

const ExternalPrefillInjector: React.FC<{
  prefillPrompt?: string | null;
  onConsumed?: () => void;
}> = ({ prefillPrompt, onConsumed }) => {
  const aui = useAui();
  useEffect(() => {
    if (prefillPrompt) {
      try {
        aui.composer().setText(prefillPrompt);
      } catch {
        // ignore if composer not mounted yet
      }
      onConsumed?.();
    }
  }, [prefillPrompt, aui, onConsumed]);
  return null;
};

export interface ChatPaneProps extends ChatToolCallbacks {
  projectId: string;
  threadId: string;
  threads?: AuthoringChatThreadSummary[];
  activeThreadId?: string;
  onSelectThread?: (threadId: string) => void | Promise<void>;
  onCreateThread?: (title?: string) => void | Promise<void>;
  onRenameThread?: (threadId: string, nextTitle: string) => void | Promise<void>;
  onArchiveThread?: (threadId: string) => void | Promise<void>;
  savedProjects?: AuthoringSavedProjectOption[];
  activeProjectId?: string;
  onSelectProject?: (projectId: string) => void | Promise<void>;
  selectedModelId?: string;
  dimetricView?: boolean;
  styleSheetReference?: string;
  prefillPrompt?: string | null;
  onPrefillConsumed?: () => void;
}

export const ChatPane: React.FC<ChatPaneProps> = (props) => {
  const {
    threadId,
    threads: controlledThreads,
    activeThreadId: controlledActiveThreadId,
    onSelectThread,
    onCreateThread,
    onRenameThread,
    onArchiveThread,
    savedProjects,
    activeProjectId,
    onSelectProject,
  } = props;

  // Fallback client-side multi-thread state when parent doesn't supply controlled handlers
  const [fallbackThreads, setFallbackThreads] = useState<AuthoringChatThreadSummary[]>(() =>
    controlledThreads && controlledThreads.length > 0
      ? controlledThreads
      : [{ id: controlledActiveThreadId || threadId, title: "Main Conversation" }]
  );
  const [fallbackActiveId, setFallbackActiveId] = useState<string>(
    controlledActiveThreadId || threadId
  );

  useEffect(() => {
    if (controlledThreads && controlledThreads.length > 0) {
      setFallbackThreads(controlledThreads);
    }
  }, [controlledThreads]);

  useEffect(() => {
    const nextActive = controlledActiveThreadId || threadId;
    setFallbackActiveId(nextActive);
    setFallbackThreads((prev) =>
      prev.some((t) => t.id === nextActive)
        ? prev
        : [...prev, { id: nextActive, title: `Conversation ${prev.length + 1}` }]
    );
  }, [controlledActiveThreadId, threadId]);

  const effectiveThreads =
    controlledThreads && controlledThreads.length > 0 ? controlledThreads : fallbackThreads;
  const effectiveThreadId = controlledActiveThreadId || fallbackActiveId || threadId;

  const handleSelectThread = useCallback(
    async (nextId: string) => {
      if (onSelectThread) {
        await onSelectThread(nextId);
      } else {
        setFallbackActiveId(nextId);
      }
    },
    [onSelectThread]
  );

  const handleCreateThread = useCallback(
    async (title?: string) => {
      if (onCreateThread) {
        await onCreateThread(title);
        return;
      }
      const createdId = `thread-${props.projectId}-${Date.now()}`;
      const nextThread: AuthoringChatThreadSummary = {
        id: createdId,
        projectId: props.projectId,
        title: title?.trim() || `Conversation ${fallbackThreads.length + 1}`,
        isArchived: false,
        createdAt: new Date().toISOString(),
      };
      setFallbackThreads((prev) => [...prev, nextThread]);
      setFallbackActiveId(createdId);
    },
    [fallbackThreads.length, onCreateThread, props.projectId]
  );

  const handleRenameThread = useCallback(
    async (targetId: string, nextTitle: string) => {
      if (onRenameThread) {
        await onRenameThread(targetId, nextTitle);
        return;
      }
      setFallbackThreads((prev) =>
        prev.map((t) => (t.id === targetId ? { ...t, title: nextTitle } : t))
      );
    },
    [onRenameThread]
  );

  const handleArchiveThread = useCallback(
    async (targetId: string) => {
      if (onArchiveThread) {
        await onArchiveThread(targetId);
        return;
      }
      setFallbackThreads((prev) => {
        const updated = prev.map((t) =>
          t.id === targetId ? { ...t, isArchived: true } : t
        );
        const remaining = updated.filter((t) => !t.isArchived);
        if (remaining.length === 0) {
          const freshId = `thread-${props.projectId}-${Date.now()}`;
          const fresh: AuthoringChatThreadSummary = {
            id: freshId,
            projectId: props.projectId,
            title: "New Conversation",
            isArchived: false,
          };
          setFallbackActiveId(freshId);
          return [...updated, fresh];
        }
        if (targetId === effectiveThreadId) {
          setFallbackActiveId(remaining[0].id);
        }
        return updated;
      });
    },
    [effectiveThreadId, onArchiveThread, props.projectId]
  );

  return (
    <div
      data-testid="authoring-chat-pane"
      data-active-thread-id={effectiveThreadId}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        background: "#111320",
        color: "#e9ecf8",
      }}
    >
      <ConversationSwitcherBar
        threads={effectiveThreads}
        activeThreadId={effectiveThreadId}
        onSelectThread={handleSelectThread}
        onCreateThread={handleCreateThread}
        onRenameThread={handleRenameThread}
        onArchiveThread={handleArchiveThread}
        savedProjects={savedProjects}
        activeProjectId={activeProjectId ?? props.projectId}
        onSelectProject={onSelectProject}
      />

      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        <SavedConversation
          key={effectiveThreadId}
          {...props}
          threadId={effectiveThreadId}
        />
      </div>
    </div>
  );
};

const SavedConversation: React.FC<ChatPaneProps> = (props) => {
  const [history, setHistory] = useState<UIMessage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setHistory(null);
    setFailed(false);
    (async () => {
      const res = await fetch(
        `/api/authoring/stream-resume?threadId=${encodeURIComponent(
          props.threadId
        )}&afterSeq=0`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      if (res.status === 404) {
        setHistory([]);
        return;
      }
      if (!res.ok) throw new Error("Could not load chat");
      const data = (await res.json()) as {
        messages?: Parameters<typeof restoreAuthoringMessages>[0];
        events?: Parameters<typeof restoreAuthoringMessages>[1];
      };
      if (!controller.signal.aborted) {
        setHistory(
          restoreAuthoringMessages(data.messages ?? [], data.events ?? [])
        );
      }
    })().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [props.threadId, attempt]);

  if (failed) {
    return (
      <div role="alert" style={{ padding: 14, fontSize: 13 }}>
        Could not load this conversation.{" "}
        <button type="button" onClick={() => setAttempt((n) => n + 1)}>
          Retry
        </button>
      </div>
    );
  }
  if (!history) {
    return (
      <div role="status" style={{ padding: 14, fontSize: 13 }}>
        Loading conversation…
      </div>
    );
  }
  return <AuthoringConversation {...props} key={props.threadId} history={history} />;
};

const AuthoringConversation: React.FC<ChatPaneProps & { history: UIMessage[] }> = ({
  history,
  projectId,
  threadId,
  selectedModelId,
  dimetricView,
  styleSheetReference,
  prefillPrompt,
  onPrefillConsumed,
  onCardsPatched,
  onAssignArtBadge,
  onDeriveArtBadge,
  onRestoreRevision,
  onOpenSnapshot,
  onLiveSessionStarted,
  onArtGridReceived,
  onWebglCommands,
  bridgeController,
}) => {
  const restoredToolIds = useMemo(
    () =>
      new Set(
        history.flatMap((message) =>
          message.parts.flatMap((part) =>
            "toolCallId" in part && typeof part.toolCallId === "string"
              ? [part.toolCallId]
              : []
          )
        )
      ),
    [history]
  );

  const requestOptions = useRef({
    selectedModelId,
    dimetricView,
    styleSheetReference,
  });
  requestOptions.current = {
    selectedModelId,
    dimetricView,
    styleSheetReference,
  };

  const transport = useMemo(
    () =>
      new AssistantChatTransport({
        api: "/api/authoring/chat",
        body: () => ({
          projectId,
          threadId,
          modelId: requestOptions.current.selectedModelId,
          dimetricView: requestOptions.current.dimetricView,
          styleSheetReference: requestOptions.current.styleSheetReference,
        }),
      }),
    [projectId, threadId]
  );

  const runtime = useChatRuntime({ transport, messages: history });

  const callbacksValue = useMemo<ChatToolCallbacks>(
    () => ({
      restoredToolIds,
      bridgeController,
      onWebglCommands,
      onCardsPatched,
      onAssignArtBadge,
      onDeriveArtBadge,
      onRestoreRevision,
      onOpenSnapshot,
      onLiveSessionStarted,
      onArtGridReceived,
    }),
    [
      bridgeController,
      onArtGridReceived,
      onAssignArtBadge,
      onCardsPatched,
      onDeriveArtBadge,
      onLiveSessionStarted,
      onOpenSnapshot,
      onRestoreRevision,
      onWebglCommands,
      restoredToolIds,
    ]
  );

  return (
    <ChatToolCallbacksContext.Provider value={callbacksValue}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ExternalPrefillInjector
          prefillPrompt={prefillPrompt}
          onConsumed={onPrefillConsumed}
        />
        {REGISTERED_MULTIMEDIA_TOOL_UIS.map((ToolUIComponent, idx) => (
          <ToolUIComponent key={AUTHORING_MULTIMEDIA_TOOL_NAMES[idx]} />
        ))}

        <ThreadPrimitive.Root
          style={{
            display: "flex",
            flexDirection: "column",
            height: "100%",
            background: "#111320",
            color: "#e9ecf8",
          }}
        >
          <ThreadPrimitive.Viewport
            style={{
              flex: 1,
              overflowY: "auto",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <ThreadPrimitive.Empty>
              <div
                style={{
                  padding: 16,
                  borderRadius: 8,
                  background: "#171a2d",
                  border: "1px solid #2b3052",
                  fontSize: 13,
                  lineHeight: 1.5,
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 6, color: "#fab982" }}>
                  Design Cards, Pixel Art, Sets &amp; Rogue Encounters
                </div>
                <div style={{ opacity: 0.85, fontSize: 12 }}>
                  Try prompts like:
                  <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
                    <li>
                      &ldquo;Design a 3-mana 3/4 Beetle Knight with Guard and Opener: Gain 3 Armor,
                      verify it in the sandbox, and generate 4 pixel-art variations.&rdquo;
                    </li>
                    <li>
                      &ldquo;Assign A2 to Beetle Knight and build an ember projectile VFX.&rdquo;
                    </li>
                    <li>
                      &ldquo;Start a live match with Beetle Knight in my opening hand.&rdquo;
                    </li>
                  </ul>
                </div>
              </div>
            </ThreadPrimitive.Empty>

            <ThreadPrimitive.Messages
              components={{
                UserMessage: () => (
                  <MessagePrimitive.Root
                    style={{
                      alignSelf: "flex-end",
                      maxWidth: "88%",
                      background: "#283056",
                      padding: "8px 12px",
                      borderRadius: "10px 10px 2px 10px",
                      fontSize: 13,
                    }}
                  >
                    <MessagePrimitive.Parts />
                  </MessagePrimitive.Root>
                ),
                AssistantMessage: () => (
                  <MessagePrimitive.Root
                    style={{
                      alignSelf: "flex-start",
                      maxWidth: "94%",
                      background: "#171a2d",
                      border: "1px solid #282e4f",
                      padding: "10px 12px",
                      borderRadius: "10px 10px 10px 2px",
                      fontSize: 13,
                    }}
                  >
                    <MessagePrimitive.Parts
                      components={{
                        tools: {
                          Fallback: UniversalMultimediaFallback as never,
                        },
                      }}
                    />
                  </MessagePrimitive.Root>
                ),
              }}
            />
          </ThreadPrimitive.Viewport>

          <ComposerPrimitive.Root
            style={{
              display: "flex",
              gap: 8,
              padding: 12,
              borderTop: "1px solid #262b47",
              background: "#151829",
            }}
          >
            <ComposerPrimitive.Input
              placeholder="Describe a card mechanic, assign A2, request 2:1 dimetric art, or steer a live match…"
              rows={2}
              style={{
                flex: 1,
                background: "#0f111d",
                color: "#fff",
                border: "1px solid #323861",
                borderRadius: 6,
                padding: "8px 10px",
                fontSize: 13,
                resize: "none",
              }}
            />
            <ComposerPrimitive.Send
              style={{
                padding: "0 16px",
                borderRadius: 6,
                background: "#fab982",
                color: "#131524",
                border: "none",
                fontWeight: 700,
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              Send
            </ComposerPrimitive.Send>
          </ComposerPrimitive.Root>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </ChatToolCallbacksContext.Provider>
  );
};

export default ChatPane;
