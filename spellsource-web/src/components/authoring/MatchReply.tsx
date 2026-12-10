import { useRef, useState } from "react";
import { FiPlay } from "@react-icons/all-files/fi/FiPlay";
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
  if (setup.kind && setup.kind !== "draft") return "Play";
  const scenario = setup.scenario as { player0?: { deckCardIds?: unknown[]; handCardIds?: unknown[] };
    player1?: { deckCardIds?: unknown[] } } | undefined;
  if (scenario?.player0?.deckCardIds?.length || scenario?.player1?.deckCardIds?.length) return "Play with custom decks";
  if (scenario?.player0?.handCardIds?.length) return "Play with opening hand";
  return "Play";
}

export default function MatchReply({ setup, label = playLabel(setup) }: { setup: MatchSetup; label?: string }) {
  const [connection, setConnection] = useState<Connection>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);

  async function play() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    const shared = setup.kind === "shared-card" || setup.kind === "shared-snapshot";
    const operation = setup.kind === "shared-card" ? "start_shared_match"
      : setup.kind === "shared-snapshot" ? "play_snapshot"
      : setup.kind === "constructed" ? "start_constructed_bot_match" : "start_match";
    try {
      const response = await fetch(shared ? "/api/authoring/share-play" : "/api/authoring/projects", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...setup, operation, webgl: true }),
      });
      const data = await response.json();
      const seat = data.session ?? data.match;
      if (!response.ok || !seat || (!seat.playerKey && !seat.serverGameId) || !data.webglAccessToken) {
        throw new Error(data.error || "The battlefield could not connect to this match.");
      }
      setConnection({ playerKey: seat.playerKey, playerSecret: seat.playerSecret, accessToken: data.webglAccessToken });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <div className={studio.matchReply} aria-label="Playtest">
    {connection ? <BattlefieldAuthoring live {...connection} /> :
      <button type="button" disabled={pending} onClick={() => void play()}>
        <FiPlay aria-hidden /> {pending ? "Starting…" : label}
      </button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
