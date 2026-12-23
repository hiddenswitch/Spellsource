import {useEffect, useRef, useState} from "react";
import {IoPlayCircleOutline} from "@react-icons/all-files/io5/IoPlayCircleOutline";
import {reportClientFailure} from "../../lib/workshop-client-error";
import studio from "./Studio.module.css";

// An explicit Workshop invitation has its own lobby before either player starts.
// Never create a bot match just to obtain credentials for the real match.
export default function InviteOpponent({lobbyId, projectId, receipt, start, pending, label}: {
  lobbyId: string; projectId: string; receipt: string; start: () => void; pending: boolean; label: string;
}) {
  const [url, setUrl] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [retry, setRetry] = useState(0);
  const [published, setPublished] = useState(false);
  const [copied, setCopied] = useState(false);
  const latest = useRef(start);
  latest.current = start;
  const loaded = Boolean(url);

  useEffect(() => {
    if (published || (loaded && !waiting && !receipt)) return;
    const controller = new AbortController();
    let timer: number;
    let failures = 0, attempts = 0;
    const operation = receipt ? "invite_opponent" : loaded ? "opponent_ready" : "invitation_link";
    async function poll() {
      try {
        const response = await fetch("/api/authoring/share-play", {
          method: "POST", headers: {"Content-Type": "application/json"}, signal: controller.signal,
          body: JSON.stringify({operation, projectId, lobbyId, resumeToken: receipt || undefined}),
        });
        if (controller.signal.aborted) return;
        if (response.status === 410) {
          setExpired(true);
          return;
        }
        if (!response.ok) throw Error("Invitation request failed (" + response.status + ")");
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (operation === "invitation_link") {
          if (!result.token) throw Error("Missing opponent ticket");
          setUrl(location.origin + "/game#opponent=" + encodeURIComponent(result.token));
          return;
        }
        if (result.ready) {
          if (receipt) setPublished(true);
          else {
            setWaiting(false);
            latest.current();
          }
          return;
        }
        if (receipt && ++attempts >= 30) {
          setError("The host game is still connecting.");
          return;
        }
        failures = 0;
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (++failures >= 3) {
          reportClientFailure("match.request", cause, {action: operation});
          setError("Could not connect the invitation.");
          return;
        }
      }
      timer = window.setTimeout(poll, 2000);
    }
    void poll();
    return () => {controller.abort(); window.clearTimeout(timer);};
  }, [lobbyId, projectId, receipt, loaded, waiting, retry, published]);

  if (published || (expired && receipt)) return null;
  if (expired) return <small>This invitation expired. Ask for a new link.</small>;
  return <div className={studio.matchActions} role="group" aria-label="Opponent invitation">
    {error ? <>
      <span role="alert">{error}</span>
      <button type="button" onClick={() => {setError(""); setRetry(n => n + 1);}}>Retry</button>
    </> : receipt ? <span role="status">Connecting opponent…</span> : <>
      <button className={studio.startMatch} type="button" disabled={!loaded || waiting || pending}
        onClick={() => setWaiting(true)}>
        <IoPlayCircleOutline size={17} aria-hidden />{waiting ? "Waiting for opponent…" : pending ? "Connecting…" : label}
      </button>
      {url && <>
        <input readOnly aria-label="Opponent invitation link" value={url} onFocus={e => e.target.select()}/>
        <button type="button" onClick={async e => {
          const field = e.currentTarget.previousElementSibling as HTMLInputElement;
          try { await navigator.clipboard.writeText(url); setCopied(true); }
          catch { field.focus(); field.select(); }
        }}>{copied ? "Copied" : "Copy link"}</button>
      </>}
    </>}
  </div>;
}
