import { useEffect, useRef, useState } from "react";
import { graphqlHost } from "../../lib/config";

export const AUTHORING_BROADCAST_CHANNEL_PREFIX = "spellsource-authoring-";

export interface AuthoringProjectRevisionSyncEvent {
  projectId: string;
  revisionId: string;
  revisionNumber?: number;
  autoMerged?: boolean;
  source: "graphql-ws" | "broadcast-channel" | "visibility-poll";
}

export interface AuthoringThreadSyncEvent {
  id?: string | number;
  threadId: string;
  projectId: string;
  messageId: string;
  seq: number;
  chunkJson: Record<string, unknown>;
}

export interface UseAuthoringProjectSyncOptions {
  projectId: string;
  threadId?: string | null;
  headRevisionId?: string | null;
  afterSeq?: number;
  accessToken?: string | null;
  enabled?: boolean;
  graphqlEndpoint?: string;
  webSocketImpl?: typeof WebSocket;
  onRemoteRevisionDetected?: (event: AuthoringProjectRevisionSyncEvent) => void;
  onThreadEvent?: (event: AuthoringThreadSyncEvent) => void;
}

export interface UseAuthoringProjectSyncState {
  connected: boolean;
  wsConnected: boolean;
  transport: "graphql-ws" | "fallback" | "idle";
  connectionState: "disabled" | "connecting" | "connected" | "fallback";
  lastSyncedRevisionId: string | null;
}

const PROJECT_REVISION_SUBSCRIPTION_QUERY = `
  subscription OnAuthoringProjectRevisionUpdated($projectId: String!) {
    projectRevisionUpdated(projectId: $projectId) {
      projectId
      revisionId
      revisionNumber
      autoMerged
    }
  }
`;

const EDITABLE_CARD_SUBSCRIPTION_QUERY = `
  subscription OnAuthoringEditableCardUpdated {
    editableCardUpdated {
      id
      ownerUserId
      source
    }
  }
`;

const THREAD_EVENTS_SUBSCRIPTION_QUERY = `
  subscription OnAuthoringThreadEvents($threadId: String!, $afterSeq: Int) {
    authoringThreadEvents(threadId: $threadId, afterSeq: $afterSeq) {
      id
      threadId
      projectId
      messageId
      seq
      chunkJson
    }
  }
`;

/**
 * Broadcasts a newly committed revision to all open sibling browser tabs for the
 * same authoring project in 0ms via `BroadcastChannel`.
 */
export function getAuthoringBroadcastChannelName(projectId: string): string {
  return `${AUTHORING_BROADCAST_CHANNEL_PREFIX}${projectId}`;
}

export function broadcastAuthoringProjectUpdate(
  projectId: string,
  revisionId: string,
  senderTabId?: string
): void {
  if (!projectId || !revisionId || typeof BroadcastChannel === "undefined") {
    return;
  }
  try {
    const channel = new BroadcastChannel(getAuthoringBroadcastChannelName(projectId));
    channel.postMessage({
      type: "PROJECT_REVISION_UPDATED",
      projectId,
      revisionId,
      senderTabId,
      timestamp: Date.now(),
    });
    channel.close();
  } catch {
    // Ignore environments where BroadcastChannel is restricted
  }
}

/**
 * Derives the `graphql-transport-ws` WebSocket endpoint (`/subscriptions`) from
 * `graphqlHost` (matching `spellsource-graphql/src/apollo-server.ts` and `game-3js.tsx`).
 */
export function deriveAuthoringSubscriptionsWsUrl(
  hostOrEndpoint?: string,
  accessToken?: string | null
): string {
  const rawBase =
    hostOrEndpoint ||
    (typeof process !== "undefined" && process.env?.NEXT_PUBLIC_GRAPHQL_HOST) ||
    graphqlHost;
  const fallbackOrigin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "http://localhost:5678";
  const parsed = new URL(rawBase, fallbackOrigin);

  if (parsed.protocol === "https:") {
    parsed.protocol = "wss:";
  } else if (parsed.protocol === "http:") {
    parsed.protocol = "ws:";
  }

  if (!parsed.pathname || parsed.pathname === "/" || parsed.pathname.endsWith("/graphql")) {
    parsed.pathname = parsed.pathname.replace(/\/graphql\/?$/, "") + "/subscriptions";
    parsed.pathname = parsed.pathname.replace(/\/{2,}/g, "/");
  }

  if (accessToken) {
    parsed.searchParams.set("accessToken", accessToken);
  }
  return parsed.href;
}

export function resolveAuthoringSubscriptionsWsUrl(
  accessToken?: string | null,
  hostOverride?: string
): string {
  return deriveAuthoringSubscriptionsWsUrl(hostOverride, accessToken);
}

export function useAuthoringProjectSync({
  projectId,
  threadId,
  headRevisionId,
  afterSeq = 0,
  accessToken,
  enabled = true,
  graphqlEndpoint,
  webSocketImpl,
  onRemoteRevisionDetected,
  onThreadEvent,
}: UseAuthoringProjectSyncOptions): UseAuthoringProjectSyncState {
  const [connected, setConnected] = useState(false);
  const [transport, setTransport] = useState<"graphql-ws" | "fallback" | "idle">("idle");
  const [lastSyncedRevisionId, setLastSyncedRevisionId] = useState<string | null>(
    headRevisionId ?? null
  );

  const headRevisionRef = useRef<string | null>(headRevisionId ?? null);
  const lastNotifiedRevisionRef = useRef<string | null>(null);
  const wsConnectedRef = useRef(false);
  const onRemoteRevisionRef = useRef(onRemoteRevisionDetected);
  const onThreadEventRef = useRef(onThreadEvent);

  useEffect(() => {
    headRevisionRef.current = headRevisionId ?? null;
  }, [headRevisionId]);

  useEffect(() => {
    onRemoteRevisionRef.current = onRemoteRevisionDetected;
  }, [onRemoteRevisionDetected]);

  useEffect(() => {
    onThreadEventRef.current = onThreadEvent;
  }, [onThreadEvent]);

  useEffect(() => {
    if (!enabled || !projectId) {
      setConnected(false);
      setTransport("idle");
      wsConnectedRef.current = false;
      return;
    }

    let disposed = false;

    const notifyIfRevisionAdvanced = (event: AuthoringProjectRevisionSyncEvent) => {
      if (disposed || !event.revisionId) return;
      if (event.revisionId === headRevisionRef.current) return;
      if (event.revisionId === lastNotifiedRevisionRef.current) return;
      lastNotifiedRevisionRef.current = event.revisionId;
      setLastSyncedRevisionId(event.revisionId);
      onRemoteRevisionRef.current?.(event);
    };

    const pollProjectHeadOnce = async () => {
      if (disposed || typeof fetch !== "function") return;
      try {
        const res = await fetch(
          `/api/authoring/projects?projectId=${encodeURIComponent(projectId)}`
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          project?: { headRevisionId?: string | null };
        };
        const remoteHead = data?.project?.headRevisionId;
        if (remoteHead && remoteHead !== headRevisionRef.current) {
          notifyIfRevisionAdvanced({
            projectId,
            revisionId: remoteHead,
            source: "visibility-poll",
          });
        }
      } catch {
        // Ignore transient network errors during background head probe
      }
    };

    // 1. Cross-tab instant revision sync over BroadcastChannel
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(`${AUTHORING_BROADCAST_CHANNEL_PREFIX}${projectId}`);
        channel.onmessage = (ev: MessageEvent) => {
          const payload = ev.data as {
            type?: string;
            projectId?: string;
            revisionId?: string;
          } | null;
          if (
            payload &&
            payload.revisionId &&
            (!payload.projectId || payload.projectId === projectId)
          ) {
            notifyIfRevisionAdvanced({
              projectId,
              revisionId: payload.revisionId,
              source: "broadcast-channel",
            });
          }
        };
      } catch {
        channel = null;
      }
    }

    // 2. Visibility / Window Focus head-revision check when WS is unavailable or tab wakes up
    const handleVisibilityOrFocus = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      if (!wsConnectedRef.current) {
        void pollProjectHeadOnce();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", handleVisibilityOrFocus);
    }

    // 3. WebSocket speaking `graphql-transport-ws` protocol
    const WSConstructor =
      webSocketImpl ?? (typeof WebSocket !== "undefined" ? WebSocket : undefined);
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let retryCount = 0;

    const connectWebSocket = () => {
      if (disposed || !WSConstructor) {
        setTransport("fallback");
        return;
      }

      const wsUrl = deriveAuthoringSubscriptionsWsUrl(graphqlEndpoint, accessToken);
      try {
        ws = new WSConstructor(wsUrl, "graphql-transport-ws");
      } catch {
        wsConnectedRef.current = false;
        setConnected(false);
        setTransport("fallback");
        void pollProjectHeadOnce();
        return;
      }

      ws.onopen = () => {
        if (disposed || !ws) return;
        const initPayload = accessToken
          ? { Authorization: `Bearer ${accessToken}`, accessToken }
          : {};
        ws.send(JSON.stringify({ type: "connection_init", payload: initPayload }));
      };

      ws.onmessage = (rawEvent: MessageEvent) => {
        if (disposed || !ws) return;
        let msg: {
          id?: string;
          type?: string;
          payload?: {
            data?: {
              projectRevisionUpdated?: {
                projectId?: string;
                revisionId?: string;
                revisionNumber?: number;
                autoMerged?: boolean;
              };
              editableCardUpdated?: {
                id?: string;
                ownerUserId?: string;
                source?: string;
              };
              authoringThreadEvents?: {
                id?: string | number;
                threadId?: string;
                projectId?: string;
                messageId?: string;
                seq?: number;
                chunkJson?: Record<string, unknown>;
              };
            };
          };
        };
        try {
          msg = JSON.parse(String(rawEvent.data));
        } catch {
          return;
        }

        if (msg.type === "connection_ack") {
          retryCount = 0;
          wsConnectedRef.current = true;
          setConnected(true);
          setTransport("graphql-ws");

          ws.send(
            JSON.stringify({
              id: `project-rev-${projectId}`,
              type: "subscribe",
              payload: {
                query: PROJECT_REVISION_SUBSCRIPTION_QUERY,
                variables: { projectId },
              },
            })
          );

          ws.send(
            JSON.stringify({
              id: `editable-card-${projectId}`,
              type: "subscribe",
              payload: {
                query: EDITABLE_CARD_SUBSCRIPTION_QUERY,
              },
            })
          );

          if (threadId) {
            ws.send(
              JSON.stringify({
                id: `thread-events-${threadId}`,
                type: "subscribe",
                payload: {
                  query: THREAD_EVENTS_SUBSCRIPTION_QUERY,
                  variables: { threadId, afterSeq },
                },
              })
            );
          }
          return;
        }

        if (msg.type === "ping") {
          ws.send(JSON.stringify({ type: "pong" }));
          return;
        }

        if (msg.type === "next" && msg.payload?.data) {
          const revEvent = msg.payload.data.projectRevisionUpdated;
          if (revEvent?.revisionId) {
            notifyIfRevisionAdvanced({
              projectId: revEvent.projectId || projectId,
              revisionId: revEvent.revisionId,
              revisionNumber: revEvent.revisionNumber,
              autoMerged: revEvent.autoMerged,
              source: "graphql-ws",
            });
          }

          if (msg.payload.data.editableCardUpdated) {
            void pollProjectHeadOnce();
          }

          const threadEv = msg.payload.data.authoringThreadEvents;
          if (threadEv && threadEv.threadId && typeof threadEv.seq === "number") {
            onThreadEventRef.current?.({
              id: threadEv.id,
              threadId: threadEv.threadId,
              projectId: threadEv.projectId || projectId,
              messageId: threadEv.messageId || "",
              seq: threadEv.seq,
              chunkJson:
                threadEv.chunkJson && typeof threadEv.chunkJson === "object"
                  ? threadEv.chunkJson
                  : {},
            });
          }
        }
      };

      const handleDisconnect = () => {
        if (disposed) return;
        wsConnectedRef.current = false;
        setConnected(false);
        setTransport("fallback");
        if (retryCount < 5) {
          const delayMs = Math.min(10000, 500 * Math.pow(2, retryCount));
          retryCount += 1;
          reconnectTimer = setTimeout(connectWebSocket, delayMs);
          (reconnectTimer as unknown as { unref?: () => void })?.unref?.();
        }
      };

      ws.onerror = () => {
        // Browser fires onclose immediately after onerror; mark fallback ready
        wsConnectedRef.current = false;
        setConnected(false);
        setTransport("fallback");
      };

      ws.onclose = handleDisconnect;
    };

    connectWebSocket();

    return () => {
      disposed = true;
      wsConnectedRef.current = false;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch {
          // Ignore close errors during unmount
        }
      }
      if (channel) {
        try {
          channel.close();
        } catch {
          // Ignore close errors
        }
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", handleVisibilityOrFocus);
      }
    };
  }, [projectId, threadId, afterSeq, accessToken, enabled, graphqlEndpoint, webSocketImpl]);

  const connectionState: UseAuthoringProjectSyncState["connectionState"] = !enabled
    ? "disabled"
    : connected
    ? "connected"
    : transport === "fallback"
    ? "fallback"
    : "connecting";

  return {
    connected,
    wsConnected: connected,
    transport,
    connectionState,
    lastSyncedRevisionId,
  };
}

export default useAuthoringProjectSync;
