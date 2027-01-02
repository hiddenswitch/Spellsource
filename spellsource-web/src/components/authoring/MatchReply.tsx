import { useAuthoringApolloClient } from "../../lib/apollo";
import {
  ensureBrowserKeycloakGuestToken,
  executeProjectActionGql,
  executeSharePlayActionGql,
} from "../../lib/authoring-graphql-workspace";
import {combatScenario, stageBattlefieldStudy, type BattlefieldStudy} from "../../lib/battlefield-study";
import InviteOpponent from "./InviteOpponent";
import {reportClientFailure} from "../../lib/workshop-client-error";
import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
import {useArtReview} from "./ArtReview";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { FiMaximize2 } from "@react-icons/all-files/fi/FiMaximize2";
import { FiMinimize2 } from "@react-icons/all-files/fi/FiMinimize2";
import { FiRefreshCw } from "@react-icons/all-files/fi/FiRefreshCw";
import { IoPlayCircleOutline } from "@react-icons/all-files/io5/IoPlayCircleOutline";
import { BattlefieldAuthoring, type BattlefieldAuthoringProps } from "../webgl/SpellsourceWebGLCanvas";
import { humanizeArtifactTitle } from "../../lib/authoring-artifact-title";
import type { AuthoringLiveSession, CardsMap } from "../../lib/authoring-types";
import {CurrentCards} from "./DeckReply";
import BespritedArtwork from "./BespritedArtwork";
import {EffectReview} from "./EffectReview";
import studio from "./Studio.module.css";

export type MatchSetup =
  | { kind?: "draft"; battlefield?: BattlefieldAuthoringProps["battlefield"]; sourceMessageId?: string; projectId: string; expectedBaseRevisionId: string; mode: AuthoringLiveSession["mode"];
      scenario?: unknown; invitation?:string; fromSnapshotId?: string; compatibilityMode?: string }
  | {
      kind: "effect";
      cardKey?: string;
      cardName?: string;
      cardDescription?: string;
      cardTargetSelection?: string;
      manaCost?: number;
      hierarchy: string;
      battlefieldStudy?: BattlefieldStudy;
      autoPlay?: boolean;
      viewAs?: BattlefieldStudy["viewAs"];
      previous?: string;
      target?: number;
      compare?: boolean;
      multiTarget?: boolean;
      untargeted?: boolean;
      statusKind?: "frozen" | "shield" | "ongoing" | (string & {});
      stacks?: number;
      primaryTexture?: { name: string; base64Png: string };
    }
  | { kind: "shared-card"; projectId: string | null; cardKey: string }
  | { kind: "shared-snapshot"; token: string }
  | { kind: "constructed"; sourceMessageId?: string; projectId?: string; deckId: string; queueId?: string; botDeckId?: string };

interface Connection {
  playerKey?: string;
  playerSecret?: string;
  accessToken: string;
  traceparent?: string;
  matchId?: string;
}

function manualHint(setup: Extract<MatchSetup, {kind: "effect"}>) {
  const study = setup.battlefieldStudy;
  const reverse = (study?.viewAs ?? setup.viewAs) === "opponent";
  const power = study ? study.action === "hero_power" : setup.untargeted;
  const source = study?.action === "attack" ? study.source.name :
    power ? "the hero power" : reverse ? "the leftmost opposing card back" : study?.source.name ?? "the spell in hand";
  const id = study?.targetIds[0];
  const target = id != null && study ? (id < 20 ? study.players[(id - 2) / 2]?.hero :
    study.players[Math.floor(id / 10) - 2]?.units[id % 10]) : undefined;
  const aimed = study
    ? study.requiresTarget ?? id != null
    : !setup.untargeted && setup.cardTargetSelection?.trim().toUpperCase() !== "NONE";
  return aimed ? `Select ${source}, then ${target?.name ?? "the highlighted target"}.` : `Select ${source} to play.`;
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
  restored?: boolean;
}

type Reply = { opponentLobby?:string; identity: string; setup: MatchSetup; toolCallId?: string; restored?: boolean };
type Seat = {
  key: string;
  historicalCards?: CardsMap;
  connection:
    | Connection
    | {
        serverGameMessage: Record<string, unknown>;
        recordedCast?: BattlefieldAuthoringProps["recordedCast"];
      };
  reply: Reply;
  attempt: number;
};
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

export function MatchPlayerProvider({children, scope = "", projectId, historicalCards, resolveReplay}: {
  children: ReactNode;
  scope?: string;
  projectId?: string;
  historicalCards?: (revisionId: string) => CardsMap | undefined;
  resolveReplay?: (setup: MatchSetup) => Record<string, unknown>;
}) {
  const apolloClient = useAuthoringApolloClient();
  const review = useArtReview();
  const currentCards = useContext(CurrentCards);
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
  const combatReplay = useRef<{position: string; result: unknown} | undefined>(undefined);
  const previousScope = useRef(scope);
  useEffect(() => {
    if (previousScope.current === scope) return;
    combatReplay.current = undefined;
    previousScope.current = scope;
    busy.current?.abort();
    busy.current = undefined;
    activeSeat.current = undefined;
    setSeat(undefined);
    setPending(undefined);
    setError(undefined);
  }, [scope]);
  const keyFor = useCallback((reply: Reply) => "spellsource.match." + location.pathname + "." + reply.identity, []);
  const scopeKey = useCallback(() => "spellsource.active-match." + location.pathname + "." + scope, [scope]);
  const receipt = useCallback((reply: Reply) => receipts.current.get(keyFor(reply)) ?? stored(keyFor(reply)), [keyFor]);

  const request = useCallback(async (reply: Reply, kind: RequestKind) => {
    if (busy.current) return;
    const key = keyFor(reply);
    const showPlayer = (connection: Seat["connection"]) => {
      // Only matches opened on the current draft follow edits while playing.
      // A saved Play button from an earlier revision keeps that revision's art.
      const setup = reply.setup;
      const pinned = (!setup.kind || setup.kind === "draft") && setup.projectId === projectId && !setup.fromSnapshotId
        ? historicalCards?.(setup.expectedBaseRevisionId) : undefined;
      const nextSeat = {key, reply, connection, historicalCards: pinned, attempt:(activeSeat.current?.attempt ?? 0) + 1};
      activeSeat.current = nextSeat;
      if (!host) setHost(document.createElement("div"));
      setSeat(nextSeat);
    };
    if (reply.setup.kind === "effect") {
      const setup = reply.setup;
      const operation = new AbortController();
      busy.current = operation;
      setPending(key);
      setError(undefined);
      try {
        const {default: fixture} = await import("../../lib/approved-actor-cast-battlefield.json");
        if (operation.signal.aborted) return;
        const serverGameMessage =
          typeof structuredClone === "function"
            ? structuredClone(fixture)
            : JSON.parse(JSON.stringify(fixture));
        serverGameMessage.gameState.entities = serverGameMessage.gameState.entities.filter(
          (e: { id?: number; cardId?: string }) =>
            e.id !== 10 && e.cardId !== "spell_review_frost_lance"
        );
        const sourceId = setup.untargeted ? 3 : 9;
        const source = serverGameMessage.gameState.entities.find((e: { id: number; cardId?: string; location?: { zone?: string } }) =>
          setup.untargeted
            ? e.id === 3
            : e.cardId === "spell_review_arcane_missile" && e.location?.zone === "HAND")!;
        const activeHierarchy = setup.compare && setup.previous ? setup.previous : setup.hierarchy;
        if (!setup.untargeted) {
          const resolvedTitle =
            setup.cardName?.trim() ||
            (setup.cardKey ? humanizeArtifactTitle(setup.cardKey) : "Preview Spell");
          source.name = resolvedTitle;
          source.description = setup.cardDescription ?? "";
          source.cardId = setup.cardKey || "spell_effect_preview";
          if (typeof setup.manaCost === "number") {
            source.manaCost = setup.manaCost;
            source.baseManaCost = setup.manaCost;
          }
          source.art = { particleHierarchyJson: activeHierarchy };
        } else {
          source.art = { ...source.art, particleHierarchyJson: activeHierarchy };
        }
        let inferredStatusKind = setup.statusKind;
        if (!inferredStatusKind) {
          try {
            const parsedSpec = JSON.parse(activeHierarchy) as { effectCategory?: string; root?: { name?: string } };
            if (parsedSpec.effectCategory === "OngoingStatus") {
              const lowerName = `${setup.cardKey ?? ""} ${parsedSpec.root?.name ?? ""}`.toLowerCase();
              inferredStatusKind = lowerName.includes("frozen")
                ? "frozen"
                : lowerName.includes("shield") || lowerName.includes("aegis")
                ? "shield"
                : "ongoing";
            }
          } catch {
            // Leave undefined when hierarchy JSON is opaque
          }
        }
        if (!setup.battlefieldStudy && setup.viewAs === "opponent") {
          serverGameMessage.localPlayerId = 1;
          serverGameMessage.gameState.isLocalPlayerTurn = false;
        }
        if (!setup.battlefieldStudy && !setup.untargeted && setup.cardTargetSelection) {
          const selection = setup.cardTargetSelection.trim().toUpperCase();
          const spellAction = serverGameMessage.actions?.all?.find(
            (a: { sourceId?: number; actionType?: string }) =>
              a.sourceId === (source.id ?? sourceId) && a.actionType === "SPELL"
          );
          if (spellAction) {
            const targetIdsBySelection: Record<string, number[]> = {
              NONE: [],
              FRIENDLY_MINIONS: [12],
              FRIENDLY_CHARACTERS: [2, 12],
              FRIENDLY_HERO: [2],
              ENEMY_MINIONS: [17, 19, 21, 23, 25, 27],
              ENEMY_HERO: [4],
              ENEMY_CHARACTERS: [4, 17, 19, 21, 23, 25, 27],
              MINIONS: [12, 17, 19, 21, 23, 25, 27],
              HEROES: [2, 4],
              ANY: [4, 2, 12, 17, 19, 21, 23, 25, 27],
            };
            const mappedTargets = targetIdsBySelection[selection];
            if (mappedTargets) {
              spellAction.targetKeyToActions = mappedTargets.map((targetId, idx) => ({
                target: targetId,
                action: 8 + idx,
                friendlyBattlefieldIndex: 0,
              }));
            }
          }
        }
        const spellIsUntargeted =
          !setup.battlefieldStudy &&
          (setup.untargeted ||
            setup.cardTargetSelection?.trim().toUpperCase() === "NONE");
        const recordedCast = setup.battlefieldStudy
          ? stageBattlefieldStudy(serverGameMessage, setup.battlefieldStudy)
          : {
            sourceId: source.id ?? sourceId,
            targetId: setup.target,
            ...(setup.multiTarget ? { multiTarget: true } : {}),
            ...(spellIsUntargeted ? { untargeted: true } : {}),
            ...(inferredStatusKind ? { statusKind: inferredStatusKind } : {}),
            ...(typeof setup.stacks === "number" ? { stacks: setup.stacks } : {}),
          };
        let combat;
        if (projectId && setup.battlefieldStudy?.action === "attack") {
          const study = setup.battlefieldStudy;
          const position = JSON.stringify({operation: "preview_combat", projectId, scenario: combatScenario(study)});
          // Both views must use the same resolved attack, including random choices.
          let replay = combatReplay.current;
          if (replay?.position !== position) {
            const combatResult = await executeProjectActionGql<Record<string, unknown>>(
              apolloClient,
              "preview_combat",
              { projectId, scenario: combatScenario(study) },
              { signal: operation.signal }
            );
            if (combatResult.status >= 400) throw new Error("Combat preview unavailable");
            replay = {position, result: combatResult};
          }
          const {stageResolvedCombat} = await import("../../lib/combat-preview");
          if (operation.signal.aborted) return;
          combat = stageResolvedCombat(serverGameMessage, study, replay.result);
          combatReplay.current = replay;
        }
        showPlayer({serverGameMessage, recordedCast: {...recordedCast, combat, autoPlay: setup.autoPlay !== false}});
      } catch {
        if (operation.signal.aborted) return;
        setError({key, message:setup.battlefieldStudy?.action === "attack"
          ? "Could not resolve this attack. Check the combatants and try again."
          : "Could not load the effect preview."});
      } finally {
        if (busy.current === operation) {
          busy.current = undefined;
          setPending(undefined);
        }
      }
      return;
    }
    if (resolveReplay) {
      showPlayer({serverGameMessage: resolveReplay(reply.setup)});
      return;
    }
    const token = receipt(reply);
    const selection = scopeKey();
    if (kind === "resume" && !token) return;
    const controller = new AbortController();
    const timeout = kind === "resume" ? window.setTimeout(() => controller.abort(), 15000) : undefined;
    busy.current = controller;
    setPending(key);
    setError(undefined);
    const setup = reply.setup;
    const shared = setup.kind === "shared-card" || setup.kind === "shared-snapshot";
    const operation = setup.kind === "shared-card" ? "start_shared_match"
      : setup.kind === "shared-snapshot" ? "play_snapshot"
      : setup.kind === "constructed" ? "start_constructed_bot_match" : "start_match";
    const origin = !shared && reply.toolCallId && scope ? {
      threadId:scope, toolCallId:reply.toolCallId, projectId:setup.projectId ?? projectId,
      sourceMessageId:setup.sourceMessageId,
      fromSnapshotId:setup.kind === "constructed" ? undefined : setup.fromSnapshotId,
    } : {};
    let received = false;
    try {
      const targetOperation = kind === "resume" ? "resume_match" : operation;
      // Art is pinned to this reply. The rules server only receives the match setup.
      const gameplay = {...setup};
      if ("battlefield" in gameplay) delete gameplay.battlefield;
      const payload =
        kind === "resume"
          ? { resumeToken: token, ...origin }
          : {
              ...gameplay,
              opponentLobby: reply.opponentLobby,
              webgl: true,
              previousResumeToken: token || undefined,
              ...origin,
            };
      type MatchActionResult = {
        session?: { playerKey?: string; playerSecret?: string; serverGameId?: string; gameId?: string };
        match?: { playerKey?: string; playerSecret?: string; serverGameId?: string; gameId?: string };
        webglAccessToken?: string;
        resumeToken?: string;
      };
      const guestToken = shared
        ? await ensureBrowserKeycloakGuestToken({
            allowCreate: kind === "start",
            decks: false,
          })
        : undefined;
      if (controller.signal.aborted) return;
      const data = shared
        ? await executeSharePlayActionGql<MatchActionResult>(
            apolloClient,
            targetOperation,
            payload,
            { signal: controller.signal, accessToken: guestToken }
          )
        : await executeProjectActionGql<MatchActionResult>(
            apolloClient,
            targetOperation,
            payload,
            { signal: controller.signal }
          );
      if (controller.signal.aborted) return;
      received = true;
      const next = data.session ?? data.match;
      if (data.status >= 400 || !next || (!next.playerKey && !next.serverGameId) || !data.webglAccessToken) {
        if (kind === "resume" && [401, 403, 410].includes(data.status)) {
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
      if (!controller.signal.aborted) {
        if (!received) reportClientFailure("match.request", cause, {action:kind});
        setError({key, message: received ? sanitizeWorkshopErrorText(cause, "match") : "Could not reach the game. Please try again."});
      }
    } finally {
      window.clearTimeout(timeout);
      if (busy.current === controller) {
        busy.current = undefined;
        setPending(undefined);
      }
    }
  }, [apolloClient, host, keyFor, receipt, resolveReplay, scope, projectId, scopeKey, historicalCards]);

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
      if (!mounted || activeSeat.current?.key === key) return;
      if (reply.setup.kind === "effect") {
        if (reply.restored) return;
        const curKind = activeSeat.current?.reply.setup.kind;
        if (!activeSeat.current || curKind === "effect") {
          void latestRequest.current(reply, "start");
        }
        return;
      }
      if (!receipt(reply)) return;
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

  const setup = seat?.reply.setup;
  const liveCards = projectId && setup && (!setup.kind || setup.kind === "draft") && setup.projectId === projectId
    && !setup.fromSnapshotId && !resolveReplay ? seat?.historicalCards ?? currentCards : undefined;
  return <MatchPlayerContext.Provider value={{keyFor, seat, pending, error, receipt, request, register}}>
    {children}
    <div hidden ref={parking} />
    {host && seat && createPortal(<BattlefieldAuthoring live={!("serverGameMessage" in seat.connection)} {...seat.connection}
      battlefield={setup && "battlefield" in setup ? setup.battlefield : undefined} liveCards={liveCards} reviewSprites={liveCards && !seat.historicalCards ? review?.sprites : undefined} resumeAttempt={seat.attempt}
      onResumeMatch={receipt(seat.reply) ? () => { if (activeSeat.current?.key === seat.key) return request(seat.reply, "resume"); } : undefined}
      onReplayMatch={() => {
        if (activeSeat.current?.key !== seat.key) return;
        const inv = (!seat.reply.setup.kind || seat.reply.setup.kind === "draft") ? seat.reply.setup.invitation : undefined;
        return request(inv ? { ...seat.reply, opponentLobby: inv } : seat.reply, "start");
      }} />, host)}
  </MatchPlayerContext.Provider>;
}

export default function MatchReply(props: MatchReplyProps) {
  const players = <>
    <MatchPlayer {...props} />
    {(!props.setup.kind || props.setup.kind === "draft") && props.setup.sourceMessageId &&
      !props.setup.invitation && props.replyId && <WorkspaceBoard {...props} />}
  </>;
  return useContext(MatchPlayerContext) ? players : <MatchPlayerProvider>{players}</MatchPlayerProvider>;
}

// A private link offers a second board beside one saved draft. The original
// Play keeps its pinned pixels and resume token. Both use the real rules and
// conversation origin. The fragment carries a relative filename, never art.
function WorkspaceBoard({setup, replyId, toolCallId = replyId}: MatchReplyProps) {
  const client = useAuthoringApolloClient();
  const [file, setFile] = useState("");
  const [loaded, setLoaded] = useState<{file:string; board?:BattlefieldAuthoringProps["battlefield"]}>();
  useEffect(() => {
    const update = () => {
      const hash = new URLSearchParams(location.hash.slice(1));
      setFile(hash.get("board") === toolCallId ? (hash.get("file") ?? "") : "");
    };
    update();
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, [toolCallId]);
  useEffect(() => {
    if (!file) return;
    const controller = new AbortController();
    void executeProjectActionGql<{board:BattlefieldAuthoringProps["battlefield"]}>(
      client, "preview_board", {boardPath:"/workspace/artifacts/" + file}, {signal:controller.signal}
    )
      .then(({board}) => { if (!controller.signal.aborted) setLoaded({file, board}); })
      .catch(() => { if (!controller.signal.aborted) setLoaded({file}); });
    return () => controller.abort();
  }, [client, file]);
  if (!file || (setup.kind && setup.kind !== "draft")) return null;
  if (loaded?.file !== file) return <span role="status">Preparing workspace board…</span>;
  if (!loaded.board) return <span role="alert">Could not load this board. Check the files in your workspace.</span>;
  return <MatchPlayer replyId={replyId + ".preview." + file} toolCallId={toolCallId}
    label="Play workspace board" setup={{...setup, battlefield:loaded.board}} />;
}

// Sizes are logical CSS pixels. The framebuffer follows the simulated device
// even when the chat column is narrower than that device.
const screens = [
  {id:"desktop", label:"Desktop", width:1920, height:1080, dpr:1},
  {id:"tablet", label:"Tablet", width:1024, height:768, dpr:2},
  {id:"portrait", label:"Portrait", width:390, height:844, dpr:3},
  {id:"landscape", label:"Landscape", width:844, height:390, dpr:3},
];

// Resize the portal's slot, keeping the running player and its seat mounted.
// Store a ratio so the same reply still fits when the chat column changes width.
function MatchHeightGrip({slot}: {slot: {readonly current: HTMLDivElement | null}}) {
  const drag = useRef<{id: number; y: number; height: number} | null>(null);
  function resize(height?: number) {
    const frame = slot.current;
    if (!frame) return;
    if (height === undefined) {
      frame.style.removeProperty("--battlefield-aspect");
      delete frame.dataset.resizedMatch;
      return;
    }
    const width = frame.getBoundingClientRect().width;
    if (!width) return;
    const next = Math.round(Math.min(width * 1.35, Math.max(width * 0.6, height)));
    frame.dataset.resizedMatch = "";
    frame.style.setProperty("--battlefield-aspect", width + " / " + next);
  }
  return <button type="button" className={studio.matchGrip} aria-label="Resize match height"
    title="Drag or use ↑ and ↓ to resize. Double-click or press Enter to reset."
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0 || !slot.current) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {id: event.pointerId, y: event.clientY, height: slot.current.getBoundingClientRect().height};
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (start?.id === event.pointerId) resize(start.height + event.clientY - start.y);
    }}
    onLostPointerCapture={() => { drag.current = null; }}
    onDoubleClick={() => resize()}
    onClick={event => { if (event.detail === 0) resize(); }}
    onKeyDown={event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        resize();
        return;
      }
      if (!slot.current || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      event.preventDefault();
      event.stopPropagation();
      resize(slot.current.getBoundingClientRect().height + (event.key === "ArrowUp" ? -16 : 16));
    }}>
    <svg width="16" height="16" viewBox="0 0 8 8" fill="currentColor" shapeRendering="crispEdges" aria-hidden>
      <path d="M1 6h1v1H1zM2 5h1v1H2zM3 4h1v1H3zM4 3h1v1H4zM5 2h1v1H5zM6 1h1v1H6zM4 6h1v1H4zM5 5h1v1H5zM6 4h1v1H6z"/>
    </svg>
  </button>;
}

function MatchPlayer({setup, replyId, toolCallId = replyId, label = playLabel(setup), restored}: MatchReplyProps) {
  const {keyFor, seat, pending, error, request, receipt, register} = useContext(MatchPlayerContext)!;
  const identity = replyId ?? JSON.stringify(setup);
  const reply = {identity, setup, toolCallId, restored};
  const props = useRef(reply);
  props.current = reply;
  const containerRef = useRef<HTMLDivElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [screen, setScreen] = useState("");
  const [reviewError, setReviewError] = useState("");
  useLayoutEffect(() => {
    setMounted(true);
    return register(props.current, slot.current!);
  }, [identity, register]);
  const key = mounted ? keyFor(reply) : "";
  const effect = setup.kind === "effect";
  const showing = seat?.key === key && seat.reply.setup.kind === "effect" ? seat.reply.setup : undefined;
  const token = mounted && !effect && receipt(reply);
  const active = Boolean(key && seat?.key === key);
  const waiting = Boolean(key && pending === key);

  useEffect(() => {
    setReviewError("");
  }, [active, seat?.attempt]);

  useEffect(() => {
    if (!active && fullscreen) {
      setFullscreen(false);
      if (typeof document !== "undefined" && document.fullscreenElement === containerRef.current) {
        void document.exitFullscreen?.().catch(() => undefined);
      }
    }
  }, [active, fullscreen]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const raf = window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [fullscreen]);

  useEffect(() => {
    if (!fullscreen || typeof document === "undefined") return;
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) {
        setFullscreen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setFullscreen(false);
        if (document.fullscreenElement === containerRef.current) {
          void document.exitFullscreen?.().catch(() => undefined);
        }
      }
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [fullscreen]);

  const toggleFullscreen = useCallback(() => {
    setFullscreen(prev => {
      const next = !prev;
      if (typeof document !== "undefined") {
        if (next) {
          const el = containerRef.current as (HTMLDivElement & {
            requestFullscreen?: () => Promise<void>;
          }) | null;
          if (typeof el?.requestFullscreen === "function") {
            void el.requestFullscreen().catch(() => undefined);
          }
        } else if (document.fullscreenElement === containerRef.current) {
          void document.exitFullscreen?.().catch(() => undefined);
        }
      }
      return next;
    });
  }, []);

  const invitation = (!setup.kind || setup.kind === "draft") && setup.invitation
    ? <InviteOpponent key={setup.invitation} lobbyId={setup.invitation} projectId={setup.projectId}
        receipt={active && token || ""} pending={Boolean(pending)} label={label}
        start={() => request({...reply, opponentLobby:setup.invitation},"start")}/> : null;
  const isFullscreen = active && fullscreen;
  const device = active && !isFullscreen ? screens.find(s => s.id === screen) : undefined;
  return <div ref={containerRef} className={studio.matchReply} data-effect={effect || undefined} data-ready={!active || undefined} data-fullscreen={isFullscreen ? "true" : undefined} aria-label={effect ? "Effect preview" : "Playtest"}>
    {mounted && (!token || active) && !isFullscreen && invitation}
    <div ref={slot} className={studio.matchFrame}
      data-device={device?.id} data-device-width={device?.width}
      data-device-height={device?.height} data-device-dpr={device?.dpr}
      style={device ? {"--device-ratio":device.width/device.height, "--device-width":device.width+"px"} as CSSProperties : undefined}>
      {active && !isFullscreen && !device && <MatchHeightGrip slot={slot} />}
    </div>
    {!active && (!invitation || token) && <button className={studio.startMatch} type="button" disabled={Boolean(pending)}
      title={token ? "Resume this match" : undefined} aria-label={token ? `Resume match: ${label}` : undefined}
      onClick={() => void request(reply, token ? "resume" : "start")}>
      <IoPlayCircleOutline size={17} aria-hidden /> {waiting ? "Connecting…" : label}
    </button>}
    {error?.key === key && <p role="alert">{error.message} {token && !active &&
      <button type="button" disabled={Boolean(pending)} onClick={() => void request(reply, "resume")}>Reconnect to match</button>}</p>}
    {(active || token || (effect && (setup.previous || (setup.cardKey && setup.primaryTexture)))) && <div className={studio.matchActions} role="group" aria-label={effect ? "Effect actions" : "Match actions"}>
      {active && !isFullscreen && <select aria-label="Preview size" value={screen}
        onChange={event => {
          if (slot.current) {
            slot.current.style.removeProperty("--battlefield-aspect");
            delete slot.current.dataset.resizedMatch;
          }
          setScreen(event.currentTarget.value);
        }}>
        <option value="">Fit chat</option>
        {screens.map(s => <option key={s.id} value={s.id}>{s.label} · {s.width}×{s.height}</option>)}
      </select>}
      {showing && <>
        <div className={studio.motionControls}>
          <label><input type="checkbox" checked={showing.autoPlay !== false} disabled={Boolean(pending)}
            onChange={e => void request({...reply, setup: {...showing, autoPlay: e.currentTarget.checked}}, "start")} />
            Auto-play</label>
          <select aria-label="POV" value={showing.battlefieldStudy?.viewAs ?? showing.viewAs ?? "caster"}
            disabled={Boolean(pending)} onChange={e => {
              const viewAs: BattlefieldStudy["viewAs"] = e.currentTarget.value === "opponent" ? "opponent" : "caster";
              const battlefieldStudy = showing.battlefieldStudy && {...showing.battlefieldStudy, viewAs} satisfies BattlefieldStudy;
              void request({...reply, setup: {...showing, viewAs, battlefieldStudy}}, "start");
            }}>
            <option value="caster">You</option>
            <option value="opponent">Opponent</option>
          </select>
        </div>
        {seat && "recordedCast" in seat.connection && seat.connection.recordedCast &&
          <EffectReview key={seat.attempt} slot={slot} card={showing.cardKey ?? "the preview spell"}
            previous={!!showing.compare} sourceId={seat.connection.recordedCast.sourceId}
            statusKind={seat.connection.recordedCast.statusKind} onError={setReviewError}/>}
      </>}
      {effect && (showing ?? setup).previous && <button type="button" onClick={() => {
        const cur = showing ?? setup;
        void request({...reply, setup: {...cur, compare: !cur.compare}}, "start");
      }}>
        {(showing ?? setup).compare ? "Show current" : "Show previous"}
      </button>}
      {effect && setup.cardKey && setup.primaryTexture &&
        <BespritedArtwork card={setup.cardKey} texture={setup.primaryTexture.name}
          src={"data:image/png;base64," + setup.primaryTexture.base64Png} onError={setReviewError}/>}
      {!invitation && (active || token) && <button type="button" title={effect ? "Replay effect" : "Restart match"} aria-label={effect ? "Replay effect" : "Restart match"} disabled={Boolean(pending)}
        onClick={() => void request(showing ? {...reply,setup:showing} : reply, "start")}><FiRefreshCw aria-hidden /></button>}
      {active && <button
        type="button"
        data-testid="match-fullscreen-toggle-btn"
        title={isFullscreen ? "Exit full screen" : "Full screen"}
        aria-label={isFullscreen ? "Exit full screen" : "Full screen"}
        aria-pressed={isFullscreen}
        onClick={toggleFullscreen}
      >
        {isFullscreen ? <FiMinimize2 aria-hidden /> : <FiMaximize2 aria-hidden />}
      </button>}
    </div>}
    {reviewError && <p role="alert" className={studio.matchActionError}>{reviewError}</p>}
    {showing?.autoPlay === false && <p className={studio.motionHint}>{manualHint(showing)}</p>}
  </div>;
}
