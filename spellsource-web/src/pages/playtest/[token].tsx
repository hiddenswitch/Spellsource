import Head from "next/head";
import { useRouter } from "next/router";
import { useState } from "react";
import type { PlayableMatchSnapshot } from "../../lib/authoring-types";
import { flattenPlayableActions } from "../../lib/playable-action-buttons";

export default function SharedPlaytest() {
  const { query } = useRouter();
  const [match, setMatch] = useState<PlayableMatchSnapshot>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function play(actionIndex?: number) {
    setPending(true);
    setError("");
    try {
      const body = actionIndex === undefined ? { operation: "play_snapshot", token: query.token }
        : { operation: "play_action", sessionId: match?.sessionId, playerSecret: match?.playerSecret, actionIndex };
      const res = await fetch("/api/authoring/share-play", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.match) throw new Error(data.error || "Playtest unavailable");
      setMatch(data.match);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(false);
    }
  }
  const entities = match?.gameState?.entities ?? [];
  return <main style={{ maxWidth: 760, margin: "3rem auto", padding: "1rem" }}>
    <Head><title>Shared playtest · Spellsource</title><meta name="robots" content="noindex" /><meta name="referrer" content="no-referrer" /></Head>
    <h1>Shared playtest</h1>
    <button disabled={pending || !query.token} onClick={() => void play()}>{match ? "Restart from snapshot" : "Play from snapshot"}</button>
    {error && <p role="alert">{error}</p>}
    {match && <>
      <h2>{match.gameOver ? "Game over" : `Turn ${match.turnNumber}`}</h2>
      {[1, 0].map(owner => <section key={owner}>
        <h3>{owner === 1 ? "Opponent" : "Your board"}</h3>
        <ul>{entities.filter(entity => entity.owner === owner && ["BATTLEFIELD","HERO"].includes(String(entity.location?.zone))).map(entity =>
          <li key={entity.id}>{entity.name} · {entity.attack ?? 0} attack · {entity.hp ?? 0} health</li>)}</ul>
      </section>)}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>{flattenPlayableActions(match.actions?.all, entities, "").map(action =>
        <button key={action.actionIndex} disabled={pending} onClick={() => void play(action.actionIndex)}>{action.label}</button>)}</div>
    </>}
  </main>;
}
