import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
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
import type {
  ArtVariationBadgeEntry,
  AuthoringGameSnapshot,
  AuthoringLiveSession,
  CardsMap,
  SandboxValidationReport,
  SnapshotCompatibilityMode,
} from "../../lib/authoring-types";

interface ChatToolCallbacks {
  restoredToolIds?: ReadonlySet<string>;
  onCardsPatched?: (revisionId: string, cardsMap: CardsMap) => void;
  onAssignArtBadge?: (badge: ArtVariationBadgeEntry) => void;
  onDeriveArtBadge?: (badge: ArtVariationBadgeEntry) => void;
  onRestoreRevision?: (revisionId: string) => void;
  onOpenSnapshot?: (snapshotId: string, mode: SnapshotCompatibilityMode) => void;
  onLiveSessionStarted?: (session: AuthoringLiveSession) => void;
  onArtGridReceived?: (items: ArtVariationBadgeEntry[]) => void;
}

const ChatToolCallbacksContext = createContext<ChatToolCallbacks>({});

const CardPatchToolCard = makeAssistantToolUI<
  { summary?: string; cards?: { cardKey: string }[] },
  {
    status?: "COMMITTED" | "CONFLICT";
    revisionId?: string;
    revisionNumber?: number;
    summary?: string;
    updatedCardKeys?: string[];
    cardsMap?: CardsMap;
    consistencyNotes?: Record<string, { warnings: string[]; errors: string[] }>;
  }
>({
  toolName: "upsert_cards",
  render: ({ args, result, status, toolCallId }) => {
    const callbacks = useContext(ChatToolCallbacksContext);

    useEffect(() => {
      if (!callbacks.restoredToolIds?.has(toolCallId) && result?.status === "COMMITTED" && result.revisionId && result.cardsMap) {
        callbacks.onCardsPatched?.(result.revisionId, result.cardsMap);
      }
    }, [result?.status, result?.revisionId]);

    return (
      <div
        style={{
          margin: "8px 0",
          padding: 10,
          borderRadius: 6,
          background: "#191e34",
          border: "1px solid #353d6b",
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong>
            Card Patch:{" "}
            {result?.summary ?? args?.summary ?? "Updating CardDesc…"}
          </strong>
          <span style={{ fontSize: 11, color: "#fab982" }}>
            {status.type === "running"
              ? "Streaming…"
              : result?.status === "CONFLICT"
              ? "3-Way Conflict"
              : `Rev #${result?.revisionNumber ?? "HEAD"}`}
          </span>
        </div>
        {result?.updatedCardKeys && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
            {result.updatedCardKeys.map((k) => (
              <span
                key={k}
                style={{
                  padding: "2px 7px",
                  borderRadius: 4,
                  background: "#262d4f",
                  fontFamily: "monospace",
                  fontSize: 11,
                }}
              >
                {k}
              </span>
            ))}
          </div>
        )}
        {result?.revisionId && callbacks.onRestoreRevision && (
          <div style={{ marginTop: 6 }}>
            <button
              type="button"
              onClick={() => callbacks.onRestoreRevision?.(result.revisionId!)}
              style={{ fontSize: 11, padding: "2px 8px" }}
            >
              Restore Point (Rev #{result.revisionNumber})
            </button>
          </div>
        )}
      </div>
    );
  },
});

const SandboxTestToolCard = makeAssistantToolUI<
  { fuzzGames?: number },
  { revisionId?: string; report?: SandboxValidationReport }
>({
  toolName: "validate_and_test_cards",
  render: ({ result, status }) => {
    const report = result?.report;
    return (
      <div
        style={{
          margin: "8px 0",
          padding: 10,
          borderRadius: 6,
          background: "#16202e",
          border:
            report?.status === "PASSED"
              ? "1px solid #48a97b"
              : report?.status === "FAILED"
              ? "1px solid #c95b6b"
              : "1px solid #353d6b",
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <strong>Isolated Sandbox JUnit 6 & JIT Verification</strong>
          <span>
            {status.type === "running"
              ? "Running in Sandbox…"
              : `${report?.status ?? "DONE"} (${report?.durationMs ?? 0}ms)`}
          </span>
        </div>
        {report?.testAssertions?.map((a, idx) => (
          <div
            key={idx}
            style={{
              marginTop: 4,
              fontSize: 11,
              color: a.passed ? "#81b29a" : "#e07a5f",
            }}
          >
            {a.passed ? "✓" : "✗"} {a.name}: {a.message}
          </div>
        ))}
      </div>
    );
  },
});

const artGridCard = (toolName: string) => makeAssistantToolUI<
  { brief?: string; batchSize?: number; view?: string },
  {
    error?: string;
    remainingCardKeys?: string[];
    seriesPrefix?: string;
    prompt?: string;
    modelUri?: string;
    view?: string;
    items?: ArtVariationBadgeEntry[];
  }
>({
  toolName,
  render: ({ args, result, status }) => {
    const callbacks = useContext(ChatToolCallbacksContext);
    const items = result?.items ?? [];

    useEffect(() => {
      if (items.length > 0) {
        callbacks.onArtGridReceived?.(items);
      }
    }, [items.length]);

    return (
      <div
        style={{
          margin: "8px 0",
          padding: 10,
          borderRadius: 6,
          background: "#1b1830",
          border: "1px solid #4c3d75",
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
          <strong>
            {toolName === "generate_card_set_art" ? "Card set artwork" : "Sprite variations"}
          </strong>
          <span style={{ fontSize: 11, color: "#fab982" }}>
            {status.type === "running"
              ? "Scaling KEDA / Sampling 16 steps…"
              : `${items.length} Sprites Ready`}
          </span>
        </div>
        {result?.error && <p role="alert">{result.error} · {result.remainingCardKeys?.length} cards remaining</p>}
        {items.length > 0 && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
              gap: 8,
            }}
          >
            {items.map((item) => (
              <div
                key={item.badge}
                style={{
                  position: "relative",
                  background: "#111320",
                  borderRadius: 6,
                  padding: 8,
                  border: "1px solid #353b63",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span
                    style={{
                      background: "#fab982",
                      color: "#131524",
                      fontWeight: 700,
                      padding: "1px 7px",
                      borderRadius: 4,
                      fontSize: 11,
                    }}
                  >
                    {item.badge} {item.cardKey}
                  </span>
                  <span style={{ fontSize: 10, opacity: 0.7 }}>seed {item.seed}</span>
                </div>
                <div
                  style={{
                    height: 84,
                    background:
                      "repeating-conic-gradient(#1a1d2e 0% 25%, #23273d 0% 50%) 50% / 12px 12px",
                    borderRadius: 4,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={item.artUrl}
                    alt={item.badge}
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = "none";
                    }}
                    style={{ maxHeight: "100%", imageRendering: "pixelated" }}
                  />
                </div>
                <div style={{ display: "flex", gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => callbacks.onAssignArtBadge?.(item)}
                    style={{ fontSize: 11, flex: 1, padding: "2px 6px" }}
                  >
                    Assign {item.badge}
                  </button>
                  <button
                    type="button"
                    onClick={() => callbacks.onDeriveArtBadge?.(item)}
                    style={{ fontSize: 11, padding: "2px 6px" }}
                  >
                    Vary
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  },
});

const ArtVariationGridCard = artGridCard("generate_card_art_variations");
const CardSetArtGrid = artGridCard("generate_card_set_art");

const SnapshotToolCard = makeAssistantToolUI<
  { operation?: string; snapshotLabel?: string },
  {
    operation?: string;
    session?: AuthoringLiveSession;
    snapshot?: AuthoringGameSnapshot;
    outcome?: { summary: string };
  }
>({
  toolName: "manage_game_session",
  render: ({ args, result, toolCallId }) => {
    const callbacks = useContext(ChatToolCallbacksContext);

    useEffect(() => {
      if (result?.session && !callbacks.restoredToolIds?.has(toolCallId)) {
        callbacks.onLiveSessionStarted?.(result.session);
      }
    }, [result?.session?.id]);

    return (
      <div
        style={{
          margin: "8px 0",
          padding: 10,
          borderRadius: 6,
          background: "#172627",
          border: "1px solid #3c6e71",
          fontSize: 12,
        }}
      >
        <strong>Game Session ({result?.operation ?? args?.operation})</strong>
        {result?.snapshot && (
          <div style={{ marginTop: 6, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <span>Saved: {result.snapshot.label}</span>
            {(["PINNED", "FAST_FORWARD", "TRANSPLANT"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => callbacks.onOpenSnapshot?.(result.snapshot!.id, m)}
                style={{ fontSize: 10, padding: "2px 6px" }}
              >
                Open ({m})
              </button>
            ))}
          </div>
        )}
        {result?.outcome && (
          <div style={{ marginTop: 4, fontSize: 11 }}>{result.outcome.summary}</div>
        )}
      </div>
    );
  },
});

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
  selectedModelId?: string;
  dimetricView?: boolean;
  styleSheetReference?: string;
  prefillPrompt?: string | null;
  onPrefillConsumed?: () => void;
}

export const ChatPane: React.FC<ChatPaneProps> = props => <SavedConversation key={props.threadId} {...props} />;

const SavedConversation: React.FC<ChatPaneProps> = props => {
  const [history, setHistory] = useState<UIMessage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setHistory(null);
    setFailed(false);
    (async () => {
      const res = await fetch(`/api/authoring/stream-resume?threadId=${encodeURIComponent(props.threadId)}&afterSeq=0`, {signal: controller.signal});
      if (controller.signal.aborted) return;
      if (res.status === 404) { setHistory([]); return; }
      if (!res.ok) throw new Error("Could not load chat");
      const data = await res.json();
      if (!controller.signal.aborted) setHistory(restoreAuthoringMessages(data.messages, data.events));
    })().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [props.threadId, attempt]);
  if (failed) return <div role="alert">Could not load this conversation. <button onClick={() => setAttempt(n => n + 1)}>Retry</button></div>;
  if (!history) return <div role="status">Loading conversation…</div>;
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
  ...callbacks
}) => {
  const restoredToolIds = useMemo(() => new Set(history.flatMap(message =>
    message.parts.flatMap(part => "toolCallId" in part ? [part.toolCallId] : [])
  )), [history]);

  const requestOptions = useRef({ selectedModelId, dimetricView, styleSheetReference });
  requestOptions.current = { selectedModelId, dimetricView, styleSheetReference };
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

  return (
    <ChatToolCallbacksContext.Provider value={{...callbacks, restoredToolIds}}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ExternalPrefillInjector
          prefillPrompt={prefillPrompt}
          onConsumed={onPrefillConsumed}
        />
        <CardPatchToolCard />
        <SandboxTestToolCard />
        <ArtVariationGridCard />
        <CardSetArtGrid />
        <SnapshotToolCard />

        <ThreadPrimitive.Root
          style={{
            display: "flex",
            flexDirection: "column",
            height: "100%",
            background: "#111320",
            color: "#e9ecf8",
          }}
        >
          <div
            style={{
              padding: "10px 14px",
              borderBottom: "1px solid #262b47",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              fontSize: 13,
            }}
          >
            <strong>Conversational Card & Art Architect</strong>

          </div>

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
                  Design Cards, Pixel Art, Sets & Rogue Encounters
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
                    <MessagePrimitive.Parts />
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
