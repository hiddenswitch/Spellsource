import React, { useCallback, useEffect, useState } from "react";
import type { ArtifactVersionRecord } from "../../pages/api/authoring/artifact-history";
import styles from "./ArtworkReply.module.css";
import { broadcastAuthoringProjectUpdate } from "./useAuthoringProjectSync";

export interface ArtifactHistoryListProps {
  projectId: string;
  kind?: string;
  cardKey?: string;
  filePath?: string;
  onReverted?: (result: { revisionId?: string; thumbnailUrl?: string }) => void;
}

export default function ArtifactHistoryList({
  projectId,
  kind,
  cardKey,
  filePath,
  onReverted,
}: ArtifactHistoryListProps) {
  const [versions, setVersions] = useState<ArtifactVersionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError("");
    try {
      const q = new URLSearchParams({ projectId });
      if (kind) q.set("kind", kind);
      if (cardKey) q.set("cardKey", cardKey);
      if (filePath) q.set("filePath", filePath);
      const res = await fetch(`/api/authoring/artifact-history?${q.toString()}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Could not load history.");
      setVersions(Array.isArray(json.versions) ? json.versions : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load history.");
    } finally {
      setLoading(false);
    }
  }, [projectId, kind, cardKey, filePath]);

  useEffect(() => {
    void load();
  }, [load]);

  async function revert(versionId: string) {
    setRevertingId(versionId);
    setError("");
    try {
      const res = await fetch("/api/authoring/artifact-history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, versionId, kind, cardKey, filePath }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Could not revert.");
      if (json.revisionId) {
        broadcastAuthoringProjectUpdate(projectId, json.revisionId);
      }
      window.dispatchEvent(new Event("spellsource-artifacts-updated"));
      window.dispatchEvent(new Event("spellsource-pending-changes-updated"));
      onReverted?.({ revisionId: json.revisionId, thumbnailUrl: json.thumbnailUrl });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revert.");
    } finally {
      setRevertingId(null);
    }
  }

  if (loading) {
    return (
      <div className={styles.historyStrip} role="status">
        Loading history…
      </div>
    );
  }

  if (error) {
    return (
      <div className={styles.historyStrip} role="alert">
        {error}
      </div>
    );
  }

  if (!versions.length) {
    return <div className={styles.historyStrip}>No earlier versions recorded yet.</div>;
  }

  return (
    <div className={styles.historyStrip} data-testid="artifact-history-list">
      {versions.map((v) => (
        <div key={v.id} className={styles.historyRow}>
          {v.thumbnailUrl && <img src={v.thumbnailUrl} alt="" loading="lazy" />}
          <span className={styles.historyMeta} title={v.summary}>
            {v.summary}
            <small>
              {new Date(v.createdAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </small>
          </span>
          {v.isCurrent ? (
            <small>Current</small>
          ) : (
            <button
              type="button"
              className={styles.historyRevertBtn}
              disabled={Boolean(revertingId)}
              onClick={() => void revert(v.id)}
            >
              {revertingId === v.id ? "Reverting…" : "Revert"}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
