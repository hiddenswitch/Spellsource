import {
  AuthoringArtifactHistoryDocument,
  RevertAuthoringArtifactVersionDocument,
} from "../../__generated__/client";
import { useAuthoringApolloClient } from "../../lib/apollo";
import {actionFailure} from "../../lib/workshop-client-error";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { FiChevronLeft } from "@react-icons/all-files/fi/FiChevronLeft";
import { FiChevronRight } from "@react-icons/all-files/fi/FiChevronRight";
import type { ArtifactVersionRecord } from "../../server/authoring/artifacts-service";
import styles from "./ArtworkReply.module.css";
import { broadcastAuthoringProjectUpdate } from "./useAuthoringProjectSync";

export const ARTIFACT_HISTORY_PAGE_SIZE = 5;

export interface ArtifactHistoryListProps {
  projectId: string;
  kind?: string;
  cardKey?: string;
  filePath?: string;
  layout?: "inline" | "sideBuffer";
  pageSize?: number;
  selectedVersionId?: string | null;
  onSelectVersion?: (version: ArtifactVersionRecord | null) => void;
  onReverted?: (result: { revisionId?: string; thumbnailUrl?: string }) => void;
}

export default function ArtifactHistoryList({
  projectId,
  kind,
  cardKey,
  filePath,
  layout = "inline",
  pageSize = ARTIFACT_HISTORY_PAGE_SIZE,
  selectedVersionId,
  onSelectVersion,
  onReverted,
}: ArtifactHistoryListProps) {
  const apolloClient = useAuthoringApolloClient();
  const apolloClientRef = useRef(apolloClient);
  apolloClientRef.current = apolloClient;
  const [versions, setVersions] = useState<ArtifactVersionRecord[]>([]);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const containerClass =
    layout === "sideBuffer" ? styles.historySidePanel : styles.historyStrip;

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError("");
    try {
      const res = await apolloClientRef.current.query({
        query: AuthoringArtifactHistoryDocument,
        variables: {
          projectId,
          kind: kind ?? null,
          cardKey: cardKey ?? null,
          filePath: filePath ?? null,
        },
        fetchPolicy: "network-only",
      });
      const raw = res.data?.authoringArtifactHistory;
      const next: ArtifactVersionRecord[] = Array.isArray(raw)
        ? raw.map((v) => ({
            id: v.id,
            source: v.source as ArtifactVersionRecord["source"],
            title: v.title,
            summary: v.summary,
            createdAt: v.createdAt,
            ...(v.thumbnailUrl ? { thumbnailUrl: v.thumbnailUrl } : {}),
            ...(typeof v.revisionNumber === "number"
              ? { revisionNumber: v.revisionNumber }
              : {}),
            isCurrent: v.isCurrent,
          }))
        : [];
      setVersions(next);
      setPage((cur) => {
        const maxPage = Math.max(0, Math.ceil(next.length / pageSize) - 1);
        return Math.min(cur, maxPage);
      });
    } catch (err) {
      setError(actionFailure(err, "Could not load history."));
    } finally {
      setLoading(false);
    }
  }, [projectId, kind, cardKey, filePath, pageSize]);

  useEffect(() => {
    setPage(0);
    void load();
  }, [load]);

  async function revert(versionId: string) {
    setRevertingId(versionId);
    setError("");
    try {
      const res = await apolloClient.mutate({
        mutation: RevertAuthoringArtifactVersionDocument,
        variables: {
          input: {
            projectId,
            versionId,
            kind: kind ?? null,
            cardKey: cardKey ?? null,
            filePath: filePath ?? null,
          },
        },
      });
      const result = res.data?.revertAuthoringArtifactVersion;
      if (!result) throw new Error("Could not revert.");
      if (result.revisionId) {
        broadcastAuthoringProjectUpdate(projectId, result.revisionId);
      }
      window.dispatchEvent(new Event("spellsource-artifacts-updated"));
      window.dispatchEvent(new Event("spellsource-pending-changes-updated"));
      onSelectVersion?.(null);
      onReverted?.({
        revisionId: result.revisionId ?? undefined,
        thumbnailUrl: result.thumbnailUrl ?? undefined,
      });
      await load();
    } catch (err) {
      setError(actionFailure(err, "Could not revert."));
    } finally {
      setRevertingId(null);
    }
  }

  if (loading) {
    return (
      <div className={containerClass} data-layout={layout} role="status">
        Loading history…
      </div>
    );
  }

  if (error) {
    return (
      <div className={containerClass} data-layout={layout} role="alert">
        {error}
      </div>
    );
  }

  if (!versions.length) {
    return (
      <div className={containerClass} data-layout={layout}>
        No earlier versions recorded yet.
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil(versions.length / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  const start = safePage * pageSize;
  const visibleVersions = versions.slice(start, start + pageSize);

  return (
    <div
      className={containerClass}
      data-testid="artifact-history-list"
      data-layout={layout}
    >
      {(totalPages > 1 || selectedVersionId) && (
        <div className={styles.historyHeader}>
          {totalPages > 1 && (
            <div
              className={styles.historyPager}
              data-testid="artifact-history-pager"
            >
              <button
                type="button"
                aria-label="Previous history page"
                disabled={safePage <= 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                <FiChevronLeft aria-hidden />
              </button>
              <span>
                {start + 1}–{Math.min(versions.length, start + pageSize)} of{" "}
                {versions.length}
              </span>
              <button
                type="button"
                aria-label="Next history page"
                disabled={safePage >= totalPages - 1}
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              >
                <FiChevronRight aria-hidden />
              </button>
            </div>
          )}
          {selectedVersionId && onSelectVersion && (
            <button
              type="button"
              className={styles.historyLiveBtn}
              data-testid="history-return-live-btn"
              onClick={() => onSelectVersion(null)}
            >
              Live
            </button>
          )}
        </div>
      )}
      <div className={styles.historyRows}>
        {visibleVersions.map((v) => {
          const isSelected = selectedVersionId === v.id;
          return (
            <div
              key={v.id}
              className={styles.historyRow}
              data-selected={isSelected ? "true" : "false"}
            >
              <button
                type="button"
                className={styles.historyViewBtn}
                data-testid={`history-view-${v.id}`}
                aria-pressed={isSelected}
                onClick={() => onSelectVersion?.(isSelected ? null : v)}
              >
                {v.thumbnailUrl && (
                  <img src={v.thumbnailUrl} alt="" loading="lazy" />
                )}
                <span className={styles.historyMeta} title={v.summary}>
                  {v.summary}
                  <small>
                    {new Date(v.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </small>
                </span>
              </button>
              {v.isCurrent ? (
                <small className={styles.historyCurrentTag}>Current</small>
              ) : (
                <button
                  type="button"
                  className={styles.historyRevertBtn}
                  data-testid={`history-revert-${v.id}`}
                  disabled={Boolean(revertingId)}
                  onClick={() => void revert(v.id)}
                >
                  {revertingId === v.id ? "Reverting…" : "Revert"}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
