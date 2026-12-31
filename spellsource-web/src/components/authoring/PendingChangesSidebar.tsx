import { useMutation, useQuery } from "@apollo/client/react";
import {
  AuthoringPendingChangesDocument,
  PublishAuthoringPendingChangesDocument,
} from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
import { hydratePendingChangeItemFromGql } from "../../lib/authoring-graphql-workspace";
import {actionFailure} from "../../lib/workshop-client-error";
import {SearchControl, useSearchMatches} from "./WorkshopSearch";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FiImage } from "@react-icons/all-files/fi/FiImage";
import { FiSquare } from "@react-icons/all-files/fi/FiSquare";
import { FiX } from "@react-icons/all-files/fi/FiX";
import { FiZap } from "@react-icons/all-files/fi/FiZap";
import type { PendingChangeItem } from "../../server/authoring/pending-changes-service";
import LargeCardPreview from "./LargeCardPreview";
import MatchReply from "./MatchReply";
import styles from "./artifact-sidebar.module.css";
import { broadcastAuthoringProjectUpdate } from "./useAuthoringProjectSync";

export function usePendingChangesCount(projectId: string, threadId: string): number {
  const apolloClient = useAuthoringApolloClient();
  const { data, refetch } = useQuery(AuthoringPendingChangesDocument, {
    client: apolloClient,
    variables: { projectId, threadId: threadId || null },
    skip: !projectId,
    fetchPolicy: "cache-and-network",
  });
  useEffect(() => {
    if (!projectId || typeof refetch !== "function") return;
    const refresh = () => {
      void refetch().catch(() => undefined);
    };
    window.addEventListener("spellsource-artifacts-updated", refresh);
    window.addEventListener("spellsource-pending-changes-updated", refresh);
    return () => {
      window.removeEventListener("spellsource-artifacts-updated", refresh);
      window.removeEventListener("spellsource-pending-changes-updated", refresh);
    };
  }, [projectId, threadId, refetch]);
  if (!projectId) return 0;
  return data?.authoringPendingChanges?.count ?? data?.authoringPendingChanges?.items?.length ?? 0;
}

export default function PendingChangesSidebar({
  projectId,
  threadId,
  onClose,
}: {
  projectId: string;
  threadId?: string;
  onClose: () => void;
}) {
  const apolloClient = useAuthoringApolloClient();
  const apolloClientRef = useRef(apolloClient);
  apolloClientRef.current = apolloClient;
  const [mutatePublish] = useMutation(PublishAuthoringPendingChangesDocument, {
    client: apolloClient,
  });
  const [items, setItems] = useState<PendingChangeItem[]>([]);
  const [busy, setBusy] = useState(true);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<PendingChangeItem | null>(null);
  const [error, setError] = useState("");
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!previewItem) return;
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setPreviewItem(null);
      }
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => window.removeEventListener("keydown", onWindowKeyDown, true);
  }, [previewItem]);

  const [query,setQuery] = useState("");
  const entries = useMemo(()=>items.map(item=>({id:item.id,title:item.title,
    text:[item.category,item.summary,item.cardKey].join(" ")})),[items]);
  const matches = useSearchMatches(query,entries,true);
  const ids = matches && new Set(matches.map(hit=>hit.id));
  const visible = ids ? items.filter(item=>ids.has(item.id)) : items;
  const load = useCallback(async () => {
    if (!projectId) {
      setItems([]);
      setBusy(false);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await apolloClientRef.current.query({
        query: AuthoringPendingChangesDocument,
        variables: { projectId, threadId: threadId || null },
        fetchPolicy: "network-only",
      });
      const rawItems = res.data?.authoringPendingChanges?.items;
      setItems(Array.isArray(rawItems) ? rawItems.map(hydratePendingChangeItemFromGql) : []);
    } catch (err) {
      setError(actionFailure(err, "Could not load pending changes."));
    } finally {
      setBusy(false);
    }
  }, [projectId, threadId]);

  useEffect(() => {
    closeButton.current?.focus();
  }, []);

  useEffect(() => {
    void load();
    const refresh = () => {
      void load();
    };
    window.addEventListener("spellsource-artifacts-updated", refresh);
    window.addEventListener("spellsource-pending-changes-updated", refresh);
    return () => {
      window.removeEventListener("spellsource-artifacts-updated", refresh);
      window.removeEventListener("spellsource-pending-changes-updated", refresh);
    };
  }, [load]);

  async function publish(action: "publish_all" | "publish_one", itemId?: string) {
    setPublishingId(action === "publish_all" ? "__all__" : itemId ?? null);
    setError("");
    try {
      const res = await mutatePublish({
        variables: {
          input: {
            projectId,
            threadId: threadId || null,
            action,
            itemId: itemId ?? null,
          },
        },
      });
      const result = res.data?.publishAuthoringPendingChanges;
      if (!result) throw new Error("Could not publish changes.");
      if (result.revisionId) {
        broadcastAuthoringProjectUpdate(projectId, result.revisionId);
      }
      if (Array.isArray(result.state?.items)) {
        const nextItems = result.state.items.map(hydratePendingChangeItemFromGql);
        setItems(nextItems);
        setPreviewItem((cur) =>
          cur ? nextItems.find((it) => it.id === cur.id) ?? null : null
        );
      } else {
        await load();
        if (action === "publish_all" || (itemId && previewItem?.id === itemId)) {
          setPreviewItem(null);
        }
      }
      window.dispatchEvent(new Event("spellsource-artifacts-updated"));
      window.dispatchEvent(new Event("spellsource-pending-changes-updated"));
    } catch (err) {
      setError(actionFailure(err, "Could not publish changes."));
    } finally {
      setPublishingId(null);
    }
  }

  return (
    <aside
      aria-label="Pending changes"
      data-testid="pending-changes-sidebar"
      className={styles.drawer}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <header>
        <h2>Pending changes</h2>
        <div className={styles.headerActions}>
          {!matches && items.length > 0 && (
            <button
              type="button"
              className={styles.publishAllBtn}
              data-testid="publish-all-pending-btn"
              disabled={Boolean(publishingId)}
              onClick={() => void publish("publish_all")}
            >
              {publishingId === "__all__" ? "Publishing…" : "Publish All"}
            </button>
          )}
          <button
            ref={closeButton}
            type="button"
            aria-label="Close pending changes"
            title="Close pending changes"
            onClick={onClose}
          >
            <FiX />
          </button>
        </div>
      </header>
      <SearchControl label="Search pending changes" value={query} onChange={setQuery} localOnly />
      {matches && !visible.length && <p>No matching changes.</p>}
      <div>
        {error && <p role="alert">{error}</p>}
        {busy && !items.length && <p role="status">Loading pending changes…</p>}
        {!busy && !error && !items.length && (
          <p>{projectId ? "No pending changes in this conversation." : "Open a conversation to review pending changes."}</p>
        )}
        {items.length > 0 && (
          <ul>
            {visible.map((item) => {
              const Icon =
                item.category === "artwork"
                  ? FiImage
                  : item.category === "effect"
                  ? FiZap
                  : FiSquare;
              const isPublishingThis =
                publishingId === "__all__" || publishingId === item.id;
              return (
                <li key={item.id} className={styles.pendingRow}>
                  <button
                    type="button"
                    className={styles.pendingPreviewBtn}
                    data-testid={`preview-pending-${item.id}`}
                    aria-label={`View ${item.title} full screen`}
                    onClick={() => setPreviewItem(item)}
                  >
                    {item.thumbnailUrl ? (
                      <img
                        src={item.thumbnailUrl}
                        alt=""
                        loading="lazy"
                        style={{ imageRendering: "pixelated" }}
                      />
                    ) : (
                      <Icon aria-hidden="true" />
                    )}
                    <div className={styles.pendingInfo}>
                      <span className={styles.pendingTitle} title={item.title}>
                        {item.title}
                      </span>
                      <small>{item.summary}</small>
                    </div>
                  </button>
                  <button
                    type="button"
                    className={styles.publishItemBtn}
                    data-testid={`publish-pending-${item.id}`}
                    disabled={Boolean(publishingId)}
                    onClick={() => void publish("publish_one", item.id)}
                  >
                    {isPublishingThis ? "Publishing…" : "Publish"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {previewItem &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${previewItem.title} full screen preview`}
            data-testid="pending-change-fullscreen-modal"
            className={styles.fullscreenOverlay}
            onClick={(e) => {
              if (e.target === e.currentTarget) setPreviewItem(null);
            }}
          >
            <div className={styles.fullscreenHeader}>
              <div className={styles.fullscreenMeta}>
                <strong>{previewItem.title}</strong>
                <small>{previewItem.summary}</small>
              </div>
              <div className={styles.fullscreenActions}>
                <button
                  type="button"
                  className={styles.publishAllBtn}
                  data-testid="pending-fullscreen-publish-btn"
                  disabled={Boolean(publishingId)}
                  onClick={() => void publish("publish_one", previewItem.id)}
                >
                  {publishingId === previewItem.id || publishingId === "__all__"
                    ? "Publishing…"
                    : "Publish"}
                </button>
                <button
                  type="button"
                  className={styles.fullscreenCloseBtn}
                  data-testid="pending-fullscreen-close-btn"
                  aria-label="Close full screen preview"
                  onClick={() => setPreviewItem(null)}
                >
                  <FiX />
                </button>
              </div>
            </div>
            <div
              className={styles.fullscreenStage}
              data-testid="pending-fullscreen-stage"
            >
              {previewItem.category === "artwork" && previewItem.thumbnailUrl ? (
                <img
                  src={previewItem.thumbnailUrl}
                  alt={previewItem.title}
                  data-testid="pending-fullscreen-artwork-img"
                  className={styles.fullscreenPixelArt}
                />
              ) : previewItem.category === "effect" ? (
                <div className={styles.fullscreenCardStage}>
                  {previewItem.cardDesc && (
                    <LargeCardPreview card={previewItem.cardDesc} />
                  )}
                  {(previewItem.effectHierarchyJson ||
                    previewItem.cardDesc?.art?.particleHierarchyJson) && (
                    <MatchReply
                      replyId={`pending-preview-${previewItem.id}`}
                      restored
                      label="Preview effect on the battlefield"
                      setup={{
                        kind: "effect",
                        cardKey: previewItem.cardKey,
                        cardName: previewItem.cardDesc?.name || previewItem.title,
                        cardDescription: previewItem.cardDesc?.description,
                        manaCost: previewItem.cardDesc?.baseManaCost,
                        hierarchy:
                          previewItem.effectHierarchyJson ||
                          previewItem.cardDesc?.art?.particleHierarchyJson ||
                          "",
                      }}
                    />
                  )}
                </div>
              ) : previewItem.cardDesc ? (
                <div className={styles.fullscreenCardStage}>
                  <LargeCardPreview card={previewItem.cardDesc} />
                </div>
              ) : previewItem.thumbnailUrl ? (
                <img
                  src={previewItem.thumbnailUrl}
                  alt={previewItem.title}
                  data-testid="pending-fullscreen-artwork-img"
                  className={styles.fullscreenPixelArt}
                />
              ) : (
                <div className={styles.fullscreenCardStage}>
                  <p>{previewItem.summary}</p>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </aside>
  );
}
