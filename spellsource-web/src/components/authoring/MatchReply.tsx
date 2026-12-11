import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FiRefreshCw } from "@react-icons/all-files/fi/FiRefreshCw";
import { IoPlayCircleOutline } from "@react-icons/all-files/io5/IoPlayCircleOutline";
import { BattlefieldAuthoring } from "../webgl/SpellsourceWebGLCanvas";
import type { AuthoringLiveSession } from "../../lib/authoring-types";
import studio from "./Studio.module.css";

export type MatchSetup =
  | { kind?: "draft"; sourceMessageId?: string; projectId: string; expectedBaseRevisionId: string; mode: AuthoringLiveSession["mode"];
      scenario?: unknown; fromSnapshotId?: string; compatibilityMode?: string }
  | { kind: "shared-card"; projectId: string | null; cardKey: string }
  | { kind: "shared-snapshot"; token: string }
  | { kind: "constructed"; sourceMessageId?: string; projectId?: string; deckId: string; queueId?: string; botDeckId?: string };

interface Connection {
  playerKey?: string;
  playerSecret?: string;
  accessToken: string;
  matchId?: string;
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
  toolCallId?: string;
}

type Reply = { identity: string; setup: MatchSetup; toolCallId?: string };
type Seat = { key: string; connection: Connection | {serverGameMessage: Record<string, unknown>}; reply: Reply; attempt: number };
type RequestKind = "start" | "resume";

const MatchPlayerContext = createContext<{
  keyFor: (reply: Reply) => string;
  seat?: Seat;
  pending?: string;
  error?: {key: string; message: string};
  receipt: (reply: Reply) => string;
  request: (reply: Reply, kind: RequestKind) => void;
  register: (reply: Reply, slot: HTMLDivElement) => () => void;
} | null>(null);

function stored(key: string) {
  try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
}

function remember(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* A private window can still play using its in-memory seat. */ }
}

export function MatchPlayerProvider({children, scope = "", projectId, resolveReplay}: {
  children: ReactNode;
  scope?: string;
  projectId?: string;
  resolveReplay?: (setup: MatchSetup) => Record<string, unknown>;
}) {
  const [seat, setSeat] = useState<Seat>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<{key: string; message: string}>();
  const [host, setHost] = useState<HTMLDivElement>();
  const parking = useRef<HTMLDivElement>(null);
  const slots = useRef(new Map<string, HTMLDivElement>());
  const receipts = useRef(new Map<string, string>());
  const selected = useRef(new Map<string, string>());
  const activeSeat = useRef<Seat | undefined>(undefined);
  const busy = useRef<AbortController | undefined>(undefined);
  const keyFor = useCallback((reply: Reply) => "spellsource.match." + location.pathname + "." + reply.identity, []);
  const scopeKey = useCallback(() => "spellsource.active-match." + location.pathname + "." + scope, [scope]);
  const receipt = useCallback((reply: Reply) => receipts.current.get(keyFor(reply)) ?? stored(keyFor(reply)), [keyFor]);

  const request = useCallback(async (reply: Reply, kind: RequestKind) => {
    if (busy.current) return;
    const key = keyFor(reply);
    const showPlayer = (connection: Seat["connection"]) => {
      const nextSeat = {key, reply, connection, attempt:(activeSeat.current?.attempt ?? 0) + 1};
      activeSeat.current = nextSeat;
      if (!host) setHost(document.createElement("div"));
      setSeat(nextSeat);
    };
    if (resolveReplay) {
      showPlayer({serverGameMessage: resolveReplay(reply.setup)});
      return;
    }
    const token = receipt(reply);
    const selection = scopeKey();
    if (kind === "resume" && !token) return;
    const controller = new AbortController();
    busy.current = controller;
    setPending(key);
    setError(undefined);
    const setup = reply.setup;
    const shared = setup.kind === "shared-card" || setup.kind === "shared-snapshot";
    const operation = setup.kind === "shared-card" ? "start_shared_match"
      : setup.kind === "shared-snapshot" ? "play_snapshot"
      : setup.kind === "constructed" ? "start_constructed_bot_match" : "start_match";
    const messageId = slots.current.get(key)?.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
    const persistedMessageId = messageId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(messageId) ? messageId : undefined;
    const origin = !shared && reply.toolCallId && scope ? {
      threadId:scope, toolCallId:reply.toolCallId, projectId:setup.projectId ?? projectId,
      sourceMessageId:setup.sourceMessageId ?? persistedMessageId,
      fromSnapshotId:setup.kind === "constructed" ? undefined : setup.fromSnapshotId,
    } : {};
    try {
      const response = await fetch(shared ? "/api/authoring/share-play" : "/api/authoring/projects", {
        method: "POST", headers: {"Content-Type":"application/json"}, signal: controller.signal,
        body: JSON.stringify(kind === "resume" ? {operation:"resume_match", resumeToken:token,...origin}
          : {...setup, operation, webgl:true, previousResumeToken:token || undefined,
            ...origin}),
      });
      if (controller.signal.aborted) return;
      const data = await response.json();
      if (controller.signal.aborted) return;
      const next = data.session ?? data.match;
      if (!response.ok || !next || (!next.playerKey && !next.serverGameId) || !data.webglAccessToken) {
        if (kind === "resume" && [401, 403, 410].includes(response.status)) {
          receipts.current.delete(key);
          remember(key, "");
          if (activeSeat.current?.key === key) {
            activeSeat.current = {...activeSeat.current, key: ""};
            setSeat(activeSeat.current);
          }
        }
        throw new Error(data.error || "The battlefield could not connect to this match.");
      }
      if (data.resumeToken) {
        receipts.current.set(key, data.resumeToken);
        remember(key, data.resumeToken);
      }
      if (!shared && kind === "start") window.dispatchEvent(new Event("spellsource-artifacts-updated"));
      selected.current.set(selection, key);
      remember(selection, key);
      showPlayer({playerKey:next.playerKey, playerSecret:next.playerSecret,
        matchId:String(next.serverGameId ?? next.gameId ?? next.playerKey), accessToken:data.webglAccessToken});
    } catch (cause) {
      if (!controller.signal.aborted) setError({key, message: cause instanceof Error ? cause.message : String(cause)});
    } finally {
      if (busy.current === controller) {
        busy.current = undefined;
        setPending(undefined);
      }
    }
  }, [host, keyFor, receipt, resolveReplay, scope, projectId, scopeKey]);

  // Keep register stable across renders. A streamed reply may remount while its seat is already live.
  const latestRequest = useRef(request);
  latestRequest.current = request;
  const register = useCallback((reply: Reply, slot: HTMLDivElement) => {
    const key = keyFor(reply);
    slots.current.set(key, slot);
    if (activeSeat.current?.key === key && host) slot.appendChild(host);
    const selection = scopeKey();
    let mounted = true;
    queueMicrotask(() => {
      if (!mounted || activeSeat.current?.key === key || !receipt(reply)) return;
      const preferred = selected.current.get(selection) ?? stored(selection);
      // Older receipts predate the active-reply marker. Pick one reproducibly, once.
      if (preferred && preferred !== key) return;
      selected.current.set(selection, key);
      void latestRequest.current(reply, "resume");
    });
    return () => {
      mounted = false;
      if (slots.current.get(key) === slot) slots.current.delete(key);
      if (host?.parentNode === slot && parking.current) parking.current.appendChild(host);
    };
  }, [host, keyFor, receipt, scopeKey]);

  useLayoutEffect(() => {
    if (!host) return;
    const slot = seat && slots.current.get(seat.key);
    (slot ?? parking.current)?.appendChild(host);
  }, [host, seat]);

  useEffect(() => () => {
    busy.current?.abort();
    busy.current = undefined;
  }, []);

  return <MatchPlayerContext.Provider value={{keyFor, seat, pending, error, receipt, request, register}}>
    {children}
    <div hidden ref={parking} />
    {host && seat && createPortal(<BattlefieldAuthoring live={!("serverGameMessage" in seat.connection)} {...seat.connection} resumeAttempt={seat.attempt}
      onResumeMatch={receipt(seat.reply) ? () => { if (slots.current.has(seat.key)) void request(seat.reply, "resume"); } : undefined} />, host)}
  </MatchPlayerContext.Provider>;
}

export default function MatchReply(props: MatchReplyProps) {
  return useContext(MatchPlayerContext) ? <MatchPlayer {...props} /> :
    <MatchPlayerProvider><MatchPlayer {...props} /></MatchPlayerProvider>;
}

function MatchPlayer({setup, replyId, toolCallId = replyId, label = playLabel(setup)}: MatchReplyProps) {
  const {keyFor, seat, pending, error, request, receipt, register} = useContext(MatchPlayerContext)!;
  const identity = replyId ?? JSON.stringify(setup);
  const reply = {identity, setup, toolCallId};
  const props = useRef(reply);
  props.current = reply;
  const slot = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);
  useLayoutEffect(() => {
    setMounted(true);
    return register(props.current, slot.current!);
  }, [identity, register]);
  const key = mounted ? keyFor(reply) : "";
  const token = mounted && receipt(reply);
  const active = Boolean(key && seat?.key === key);
  const waiting = Boolean(key && pending === key);
  return <div className={studio.matchReply} data-ready={!active || undefined} aria-label="Playtest">
    <div ref={slot} />
    {!active && <button className={studio.startMatch} type="button" disabled={Boolean(pending)}
      title={token ? "Resume this match" : undefined} aria-label={token ? `Resume match · ${label}` : undefined}
      onClick={() => void request(reply, token ? "resume" : "start")}>
      <IoPlayCircleOutline size={17} aria-hidden /> {waiting ? "Connecting…" : label}
    </button>}
    {error?.key === key && <p role="alert">{error.message} {token &&
      <button type="button" disabled={Boolean(pending)} onClick={() => void request(reply, "resume")}>Reconnect to match</button>}</p>}
    {(active || token) && <div className={studio.matchActions} role="group" aria-label="Match actions">
      <button type="button" title="Restart match" aria-label="Restart match" disabled={Boolean(pending)}
        onClick={() => void request(reply, "start")}><FiRefreshCw aria-hidden /></button>
    </div>}
  </div>;
}
