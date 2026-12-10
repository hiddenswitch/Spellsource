import { useState } from "react";

export default function SnapshotPlayLink({ snapshotId }: { snapshotId: string }) {
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);
  async function share(enabled: boolean) {
    setPending(true);
    try {
      const res = await fetch("/api/authoring/projects", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "set_snapshot_play_link", snapshotId, enabled }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Unable to update play link");
      setUrl(data.token ? new URL("/playtest/" + data.token, location.origin).href : "");
      setStatus(enabled ? "" : "Revoked");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }
  return <span>
    <button disabled={pending} onClick={() => void share(true)}>Share playtest</button>
    <button disabled={pending} onClick={() => void share(false)}>Revoke link</button>
    {url && <input aria-label="Play-only link" readOnly value={url} onFocus={e => e.target.select()} />}
    <output>{status}</output>
  </span>;
}
