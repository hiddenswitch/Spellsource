import { useEffect, useRef, useState } from "react";
import { FiRefreshCw } from "@react-icons/all-files/fi/FiRefreshCw";
import { IoPlayCircleOutline } from "@react-icons/all-files/io5/IoPlayCircleOutline";
import { BattlefieldAuthoring } from "../webgl/SpellsourceWebGLCanvas";
import type { AuthoringLiveSession } from "../../lib/authoring-types";
import studio from "./Studio.module.css";

export type MatchSetup =
  | { kind?: "draft"; projectId: string; expectedBaseRevisionId: string; mode: AuthoringLiveSession["mode"];
      scenario?: unknown; fromSnapshotId?: string; compatibilityMode?: string }
  | { kind: "shared-card"; projectId: string | null; cardKey: string }
  | { kind: "shared-snapshot"; token: string }
  | { kind: "constructed"; deckId: string; queueId?: string; botDeckId?: string };

interface Connection {
  playerKey?: string;
  playerSecret?: string;
  accessToken: string;
}

function playLabel(setup: MatchSetup) {
  if (setup.kind && setup.kind !== "draft") return "Play match";
  const scenario = setup.scenario as { player0?: { handCardIds?: string[]; deckCardIds?: string[] };
    player1?: { deckCardIds?: string[] } } | undefined;
  const name = (id: string) => id.replace(/^(spell|minion|weapon|hero_power|card)_/, "").replace(/_/g, " ").replace(/\b\w/g, ch => ch.toUpperCase());
  const opponent = scenario?.player1?.deckCardIds?.[0];
  if (opponent) return `Play against ${name(opponent)}’s deck`;
  const deck = scenario?.player0?.deckCardIds?.[0];
  if (deck) return `Play the ${name(deck)} deck`;
  const opening = scenario?.player0?.handCardIds?.[0];
  return opening ? `Start with ${name(opening)} in hand` : "Play match";
}

interface MatchReplyProps {
  setup: MatchSetup;
  label?: string;
  replyId?: string;
}

export default function MatchReply({ setup, label = playLabel(setup), replyId }: MatchReplyProps) {
  const identity = replyId ?? JSON.stringify(setup);
  return <MatchPlayer key={identity} identity={identity} setup={setup} label={label} />;
}

function MatchPlayer({ setup, label, identity }: MatchReplyProps & { identity: string }) {
  const [connection, setConnection] = useState<Connection>();
  const [pending, setPending] = useState(false);
  const [reconnectCount, setReconnectCount] = useState(0);
  const [resumeToken, setResumeToken] = useState("");
  const [error, setError] = useState("");
  const busy = useRef(false);
  const shared = setup.kind === "shared-card" || setup.kind === "shared-snapshot";
  const endpoint = shared ? "/api/authoring/share-play" : "/api/authoring/projects";
  const storageKey = () => "spellsource.match." + location.pathname + "." + identity;

  async function requestSeat(body: Record<string, unknown>, signal?: AbortSignal) {
    const response = await fetch(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal,
    });
    if (signal?.aborted) return;
    if (body.operation === "resume_match" && [401, 403].includes(response.status)) {
      setConnection(undefined);
      setResumeToken("");
      try { localStorage.removeItem(storageKey()); } catch { /* Storage can be disabled. */ }
      return false;
    }
    const data = await response.json();
    const seat = data.session ?? data.match;
    if (!response.ok || !seat || (!seat.playerKey && !seat.serverGameId) || !data.webglAccessToken)
      throw new Error(data.error || "The battlefield could not connect to this match.");
    if (signal?.aborted) return;
    if (data.resumeToken) {
      setResumeToken(data.resumeToken);
      try { localStorage.setItem(storageKey(), data.resumeToken); } catch { /* Storage can be disabled. */ }
    }
    setConnection({ playerKey: seat.playerKey, playerSecret: seat.playerSecret, accessToken: data.webglAccessToken });
    return true;
  }

  useEffect(() => {
    let token: string | null;
    try { token = localStorage.getItem(storageKey()); } catch { return; }
    if (!token) return;
    const controller = new AbortController();
    setResumeToken(token);
    setPending(true);
    requestSeat({ operation: "resume_match", resumeToken: token }, controller.signal)
      .catch(err => { if (!controller.signal.aborted) setError(err.message || "Could not restore this match."); })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [identity, endpoint]);

  async function reconnect() {
    if (busy.current || !resumeToken) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      if (await requestSeat({ operation: "resume_match", resumeToken })) setReconnectCount(count => count + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reconnect to this match.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function play() {
    if (busy.current || pending) return;
    busy.current = true;
    setPending(true);
    setError("");
    const operation = setup.kind === "shared-card" ? "start_shared_match"
      : setup.kind === "shared-snapshot" ? "play_snapshot"
      : setup.kind === "constructed" ? "start_constructed_bot_match" : "start_match";
    try {
      await requestSeat({ ...setup, operation, webgl: true, previousResumeToken: resumeToken || undefined });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <div className={studio.matchReply} data-ready={!connection && !resumeToken || undefined} aria-label="Playtest">
    {connection ? <BattlefieldAuthoring key={connection.playerKey || identity} resumeAttempt={reconnectCount} live {...connection} onResumeMatch={resumeToken ? reconnect : undefined} /> :
      resumeToken ? pending && <small role="status">Connecting…</small> :
      <button className={studio.startMatch} type="button" disabled={pending} onClick={() => void play()}>
        <IoPlayCircleOutline size={17} aria-hidden /> {pending ? "Starting…" : label}
      </button>}
    {error && <p role="alert">{error} {resumeToken &&
      <button type="button" disabled={pending} onClick={() => void reconnect()}>Reconnect to match</button>}</p>}
    {(connection || resumeToken) && <div className={studio.matchActions} role="group" aria-label="Match actions">
      <button type="button" title="Restart match" aria-label="Restart match" disabled={pending} onClick={() => void play()}>
        <FiRefreshCw aria-hidden />{!connection && !pending && " Restart match"}
      </button>
    </div>}
  </div>;
}
