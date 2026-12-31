import { useSubscription } from "@apollo/client/react";
import { useEffect, useRef, useState } from "react";
import {
  AuthoringProjectDocument,
  AuthoringWorkspaceUpdatedDocument,
  type AuthoringWorkspaceUpdatedSubscription,
} from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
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

export type AuthoringWorkspaceRealtimeEvent =
  AuthoringWorkspaceUpdatedSubscription["authoringWorkspaceUpdated"];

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
  onWorkspaceEvent?: (event: AuthoringWorkspaceRealtimeEvent) => void;
  onThreadEvent?: (event: AuthoringThreadSyncEvent) => void;
}

export interface UseAuthoringProjectSyncState {
  connected: boolean;
  wsConnected: boolean;
  transport: "graphql-ws" | "fallback" | "idle";
  connectionState: "disabled" | "connecting" | "connected" | "fallback";
  lastSyncedRevisionId: string | null;
}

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

export function deriveAuthoringSubscriptionsWsUrl(
  hostOrEndpoint?: string,
  accessToken?: string | null
): string {
  const rawBase =
    hostOrEndpoint ||
    process.env.NEXT_PUBLIC_GRAPHQL_HOST ||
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

/**
 * Subscribes to `AuthoringWorkspaceUpdatedDocument` via Apollo's single multiplexed
 * `GraphQLWsLink`. Incoming normalized entities (`AuthoringProject`, `AuthoringRevision`,
 * `AuthoringArtReviewState`, `AuthoringPendingChangesState`) merge automatically into
 * `ApolloClient`'s `InMemoryCache`, updating every active `useQuery` across tabs and sessions.
 */
export function useAuthoringProjectSync({
  projectId,
  headRevisionId,
  enabled = true,
  onRemoteRevisionDetected,
  onWorkspaceEvent,
}: UseAuthoringProjectSyncOptions): UseAuthoringProjectSyncState {
  const apolloClient = useAuthoringApolloClient();
  const [wsActive, setWsActive] = useState(false);
  const [wsFailed, setWsFailed] = useState(false);
  const [lastSyncedRevisionId, setLastSyncedRevisionId] = useState<string | null>(
    headRevisionId ?? null
  );

  const headRevisionRef = useRef<string | null>(headRevisionId ?? null);
  const lastNotifiedRevisionRef = useRef<string | null>(null);
  const onRemoteRevisionRef = useRef(onRemoteRevisionDetected);
  const onWorkspaceEventRef = useRef(onWorkspaceEvent);

  useEffect(() => {
    headRevisionRef.current = headRevisionId ?? null;
  }, [headRevisionId]);

  useEffect(() => {
    onRemoteRevisionRef.current = onRemoteRevisionDetected;
  }, [onRemoteRevisionDetected]);

  useEffect(() => {
    onWorkspaceEventRef.current = onWorkspaceEvent;
  }, [onWorkspaceEvent]);

  const active = Boolean(enabled && projectId);

  const notifyIfRevisionAdvanced = (event: AuthoringProjectRevisionSyncEvent) => {
    if (!event.revisionId) return;
    if (event.revisionId === headRevisionRef.current) return;
    if (event.revisionId === lastNotifiedRevisionRef.current) return;
    lastNotifiedRevisionRef.current = event.revisionId;
    setLastSyncedRevisionId(event.revisionId);
    onRemoteRevisionRef.current?.(event);
  };

  useSubscription(AuthoringWorkspaceUpdatedDocument, {
    client: apolloClient,
    variables: { projectId },
    skip: !active,
    onData: ({ data }) => {
      setWsActive(true);
      setWsFailed(false);
      const evt = data.data?.authoringWorkspaceUpdated;
      if (!evt) return;
      onWorkspaceEventRef.current?.(evt);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("spellsource-pending-changes-updated"));
        if (evt.type === "REVISION_UPDATED" || evt.type === "BESPRITED_SAVED") {
          window.dispatchEvent(new Event("spellsource-artifacts-updated"));
        }
      }
      const incomingRevisionId = evt.revisionId ?? evt.project?.headRevisionId ?? null;
      if (incomingRevisionId) {
        notifyIfRevisionAdvanced({
          projectId: evt.projectId || projectId,
          revisionId: incomingRevisionId,
          revisionNumber: evt.project?.headRevision?.revisionNumber,
          source: "graphql-ws",
        });
      }
    },
    onError: () => {
      setWsActive(false);
      setWsFailed(true);
    },
  });

  useEffect(() => {
    if (!active) {
      setWsActive(false);
      setWsFailed(false);
      return;
    }

    let disposed = false;

    const refreshProjectViaGraphQL = async () => {
      if (disposed) return;
      try {
        const res = await apolloClient.query({
          query: AuthoringProjectDocument,
          variables: { projectId },
          fetchPolicy: "network-only",
        });
        const remoteHead = res.data?.authoringProject?.headRevisionId;
        if (remoteHead && remoteHead !== headRevisionRef.current) {
          notifyIfRevisionAdvanced({
            projectId,
            revisionId: remoteHead,
            revisionNumber: res.data?.authoringProject?.headRevision?.revisionNumber,
            source: "visibility-poll",
          });
        }
      } catch {
        // Ignore transient network errors during background head refresh
      }
    };

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(getAuthoringBroadcastChannelName(projectId));
        channel.onmessage = (ev: MessageEvent) => {
          const payload = ev.data as {
            projectId?: string;
            revisionId?: string;
          } | null;
          if (
            payload?.revisionId &&
            (!payload.projectId || payload.projectId === projectId)
          ) {
            void refreshProjectViaGraphQL();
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

    const handleVisibilityOrFocus = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      void refreshProjectViaGraphQL();
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", handleVisibilityOrFocus);
    }

    return () => {
      disposed = true;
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
  }, [active, apolloClient, projectId]);

  const transport: UseAuthoringProjectSyncState["transport"] = !active
    ? "idle"
    : wsFailed
    ? "fallback"
    : "graphql-ws";

  const connectionState: UseAuthoringProjectSyncState["connectionState"] = !active
    ? "disabled"
    : wsActive
    ? "connected"
    : wsFailed
    ? "fallback"
    : "connecting";

  return {
    connected: active && !wsFailed,
    wsConnected: wsActive,
    transport,
    connectionState,
    lastSyncedRevisionId,
  };
}

export default useAuthoringProjectSync;
