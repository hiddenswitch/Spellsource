import { useEffect, useRef, useState } from "react";
import type { DeckOption, OpponentDecks } from "../../lib/opponent-decks";
import { reportClientFailure } from "../../lib/workshop-client-error";

async function api(data: object) {
  const response = await fetch("/api/authoring/share-play", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!response.ok) return null;
  return response.json();
}

type Offer = { url: string; lobbyId?: string; original: string; expires: number };
export default function InviteOpponent({
  receipt,
  policy,
  configurable,
  start,
  storageKey,
}: {
  receipt: string;
  policy?: OpponentDecks;
  configurable: boolean;
  start: (id: string) => void;
  storageKey: string;
}) {
  const [mode, setMode] = useState<"setup" | "collection" | "choice" | "assigned">("setup");
  const [decks, setDecks] = useState<DeckOption[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [offer, setOffer] = useState<Offer>();
  const [status, setStatus] = useState("");
  const [retryable, setRetryable] = useState(false);
  const [busy, setBusy] = useState(false);
  const launching = useRef(false);
  const latest = useRef(start);
  latest.current = start;
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || "null") as Offer | null;
      if (saved && saved.expires > Date.now() && (saved.original === receipt || saved.lobbyId)) setOffer(saved);
    } catch {
      /* invitations work without browser storage */
    }
  }, [storageKey]);
  function save(value?: Offer) {
    setOffer(value);
    try {
      if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    } catch {
      /* private storage may be unavailable */
    }
  }
  useEffect(() => {
    setRetryable(false);
    if (!offer) return;
    let stopped = false,
      timer: number,
      attempts = 0;
    const poll = async () => {
      if (stopped) return;
      if (Date.now() >= offer.expires) {
        save();
        setStatus("Link expired.");
        return;
      }
      if (!offer.lobbyId) {
        if (offer.original !== receipt) {
          save();
          setStatus("");
          return;
        }
        timer = window.setTimeout(poll, offer.expires - Date.now());
        return;
      }
      const publish = offer.original !== receipt;
      try {
        const state = await api({
          operation: publish ? "invite_opponent" : "opponent_ready",
          lobbyId: offer.lobbyId,
          resumeToken: receipt,
          previousResumeToken: offer.original,
        });
        if (stopped) return;
        if (!publish && launching.current && ++attempts >= 30) {
          launching.current = false;
          setRetryable(true);
          setStatus("Match did not start. Try starting it again.");
          return;
        }
        if (state?.ready) {
          if (publish) {
            save();
            setStatus("Deck selected. The opponent can now join.");
            launching.current = false;
            return;
          }
          if (!launching.current) {
            launching.current = true;
            setStatus("Starting with the selected deck…");
            latest.current(offer.lobbyId);
          }
        }
        if ((!state || (publish && !state.ready)) && ++attempts >= 30) {
          launching.current = false;
          setRetryable(true);
          setStatus("Could not connect the invitation.");
          return;
        }
      } catch (cause) {
        if (++attempts >= 8) {
          reportClientFailure("match.request", cause, { action: "opponent_ready" });
          launching.current = false;
          setRetryable(true);
          setStatus("Could not reach the game.");
          return;
        }
      }
      if (!stopped) timer = window.setTimeout(poll, 2000);
    };
    timer = window.setTimeout(poll, 1500);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [offer, receipt]);
  async function configure(next: typeof mode) {
    setMode(next);
    setSelected([]);
    setStatus("");
    if ((next !== "choice" && next !== "assigned") || decks.length) return;
    setBusy(true);
    try {
      const data = await api({ operation: "host_decks", resumeToken: receipt });
      setDecks(data?.decks ?? []);
      if (!data?.decks?.length) setStatus("No playable decks available.");
    } catch (cause) {
      reportClientFailure("match.request", cause, { action: "host_decks" });
      setStatus("Could not load decks.");
    } finally {
      setBusy(false);
    }
  }
  const config: OpponentDecks | undefined =
    mode === "setup"
      ? policy
      : mode === "choice"
        ? { mode, decks: selected.map((deckId) => ({ deckId })) }
        : mode === "assigned"
          ? { mode, deck: { deckId: selected[0] } }
          : { mode };
  const fresh = config && (config.mode !== "assigned" || config.deck);
  async function invite() {
    setBusy(true);
    try {
      let current = offer;
      if (!current) {
        const result = await api({
          operation: "invite_opponent",
          resumeToken: receipt,
          opponentDecks: fresh ? config : undefined,
        });
        if (!result?.token) {
          setStatus("Check that the deck is playable and the seat is free.");
          return;
        }
        current = {
          url: location.origin + "/game#opponent=" + encodeURIComponent(result.token),
          original: receipt,
          lobbyId: result.lobbyId,
          expires: Date.now() + 3600_000,
        };
        save(current);
      }
      try {
        await navigator.clipboard.writeText(current.url);
        setStatus("Link copied.");
      } catch {
        setStatus("Copy the link below.");
      }
    } catch (cause) {
      reportClientFailure("match.request", cause, { action: "invite_opponent" });
      setStatus("Could not invite a player.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {configurable && !offer && (
        <select
          aria-label="Opponent deck"
          value={mode}
          disabled={busy}
          onChange={(e) => void configure(e.target.value as typeof mode)}
        >
          <option value="setup">{policy ? "Workshop setup · " + policy.mode : "Current opponent deck"}</option>
          <option value="collection">Opponent chooses from Collection</option>
          <option value="choice">Offer a shortlist</option>
          <option value="assigned">Assign a saved deck</option>
        </select>
      )}
      {!offer && mode === "assigned" && (
        <select
          value={selected[0] ?? ""}
          aria-label="Assigned deck"
          onChange={(e) => setSelected(e.target.value ? [e.target.value] : [])}
        >
          <option value="">Choose deck</option>
          {decks.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      )}
      {!offer && mode === "choice" && (
        <details>
          <summary>{selected.length} decks selected · choose at least two</summary>
          <div style={{ maxHeight: 180, overflowY: "auto" }}>
            {decks.map((d) => (
              <label key={d.id} style={{ display: "block" }}>
                <input
                  type="checkbox"
                  disabled={selected.length >= 24 && !selected.includes(d.id)}
                  checked={selected.includes(d.id)}
                  onChange={(e) =>
                    setSelected(e.target.checked ? [...selected, d.id] : selected.filter((id) => id !== d.id))
                  }
                />{" "}
                {d.name}
              </label>
            ))}
          </div>
        </details>
      )}
      <button
        type="button"
        disabled={
          busy || (!offer && (mode === "choice" ? selected.length < 2 : mode === "assigned" && !selected.length))
        }
        onClick={invite}
      >
        {offer ? "Copy link" : "Invite opponent"}
      </button>
      {offer?.lobbyId && retryable && (
        <button
          type="button"
          onClick={() => {
            setOffer({ ...offer });
            setStatus("");
          }}
        >
          Retry
        </button>
      )}
      {offer && (
        <input
          readOnly
          aria-label="Opponent invitation link"
          value={offer.url}
          onFocus={(e) => e.target.select()}
        />
      )}
      {(offer ? offer.lobbyId : fresh) && !launching.current && (
        <small>Keep this playtest open. Joining starts a fresh game with the chosen deck.</small>
      )}
      {status && <span role="status">{status}</span>}
    </>
  );
}
