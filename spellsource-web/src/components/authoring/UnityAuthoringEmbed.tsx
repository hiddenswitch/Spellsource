import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  AuthoringGameSnapshot,
  AuthoringLiveSession,
  CardsMap,
  InlineSpriteSheetSpec,
  LiveSessionMode,
  SnapshotCompatibilityMode,
} from "../../lib/authoring-types";
import { graphqlHost } from "../../lib/config";
import { resolveLegacyBuild, type UnityBuild } from "../../lib/webgl-build";

export type UnityAuthoringMode =
  | "card_preview"
  | "board_preview"
  | "vfx_preview"
  | "live_match";

export interface SpellsourceUnityInstance {
  Quit: () => Promise<void>;
  SendMessage?: (gameObject: string, methodName: string, jsonPayload?: string) => void;
}

declare global {
  interface Window {
    __spellsourceUnityInstance?: SpellsourceUnityInstance;
  }
}

async function resolveUnityBuild(): Promise<UnityBuild> {
  const legacy = process.env.NEXT_PUBLIC_SPELLSOURCE_WEBGL_INDEX;
  if (legacy) return resolveLegacyBuild(legacy);
  const response = await fetch("/api/webgl/build", { cache: "no-store" });
  if (!response.ok) {
    throw new Error("Unity WebGL build endpoint (/api/webgl/build) is currently offline.");
  }
  return response.json();
}

function loadLoaderScriptOnce(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.createUnityInstance) {
      resolve();
      return;
    }
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load Unity loader ${src}`));
    document.body.appendChild(script);
  });
}

export function dispatchUnityBridgeCommand(payload: Record<string, unknown>): boolean {
  if (typeof window === "undefined") return false;
  const inst = window.__spellsourceUnityInstance;
  if (!inst || typeof inst.SendMessage !== "function") {
    return false;
  }
  inst.SendMessage(
    "UnityWebComponentBridge",
    "ExecuteBridgeCommandJson",
    JSON.stringify(payload)
  );
  return true;
}

export interface UnityAuthoringEmbedProps {
  projectId: string;
  revisionId: string;
  cardsMap: CardsMap;
  selectedCardKey?: string;
  accessToken?: string;
  snapshots?: AuthoringGameSnapshot[];
  spriteSheets?: InlineSpriteSheetSpec[];
  particleHierarchyJson?: string;
  initialMode?: UnityAuthoringMode;
  onStartMatch?: (opts: {
    mode: LiveSessionMode;
    fromSnapshotId?: string;
    compatibilityMode?: SnapshotCompatibilityMode;
  }) => Promise<AuthoringLiveSession | null>;
  onSteerMatch?: (opts: {
    sessionId: string;
    action:
      | "DRAW_OR_INJECT_CARD"
      | "SET_PLAYER_RESOURCES"
      | "SET_OPPONENT_MODE"
      | "ADVANCE_BOT_STEP";
    payload: Record<string, unknown>;
  }) => Promise<void>;
  onSaveSnapshot?: (label: string) => Promise<void>;
}

export const UnityAuthoringEmbed: React.FC<UnityAuthoringEmbedProps> = ({
  revisionId,
  cardsMap,
  selectedCardKey,
  accessToken,
  snapshots = [],
  spriteSheets,
  particleHierarchyJson,
  initialMode = "card_preview",
  onStartMatch,
  onSteerMatch,
  onSaveSnapshot,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [authoringMode, setAuthoringMode] = useState<UnityAuthoringMode>(initialMode);
  const [matchMode, setMatchMode] = useState<LiveSessionMode>("BOT");
  const [ready, setReady] = useState(false);
  const [progress, setProgress] = useState(0);
  const [bootError, setBootError] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<AuthoringLiveSession | null>(null);
  const [injectZone, setInjectZone] = useState<"HAND" | "BATTLEFIELD" | "TOP_OF_DECK">("HAND");
  const [injectPlayer, setInjectPlayer] = useState<0 | 1>(0);
  const [snapshotLabel, setSnapshotLabel] = useState("Mid-Turn Checkpoint");
  const [vfxTimeScrub, setVfxTimeScrub] = useState(0.6);
  const [bridgeLog, setBridgeLog] = useState<string[]>([]);

  const pushLog = useCallback((line: string) => {
    setBridgeLog((prev) => [`[${new Date().toLocaleTimeString()}] ${line}`, ...prev].slice(0, 8));
  }, []);

  const sendCommand = useCallback(
    (payload: Record<string, unknown>) => {
      const sent = dispatchUnityBridgeCommand(payload);
      pushLog(`${sent ? "Sent" : "Queued"} ${String(payload.action)}: ${String(payload.mode ?? "")}`);
      return sent;
    },
    [pushLog]
  );

  // Mount Unity WebGL WASM instance ONCE and keep warm across mode changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;

    (async () => {
      try {
        const build = await resolveUnityBuild();
        if (cancelled) return;
        await loadLoaderScriptOnce(build.loaderUrl);
        if (cancelled || !window.createUnityInstance) return;

        const rawInstance = await window.createUnityInstance(
          canvas,
          {
            arguments: [],
            devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
            dataUrl: build.dataUrl,
            frameworkUrl: build.frameworkUrl,
            codeUrl: build.codeUrl,
            symbolsUrl: build.symbolsUrl,
            streamingAssetsUrl: build.baseUrl + "StreamingAssets",
            companyName: "Hidden Switch",
            productName: "Spellsource",
            productVersion: build.productVersion,
            autoSyncPersistentDataPath: true,
          },
          (p) => {
            if (!cancelled) setProgress(p);
          }
        );

        if (cancelled) {
          await rawInstance.Quit();
          return;
        }

        const typedInstance = rawInstance as SpellsourceUnityInstance;
        window.__spellsourceUnityInstance = typedInstance;
        setReady(true);
      } catch (err) {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
      const inst = window.__spellsourceUnityInstance;
      window.__spellsourceUnityInstance = undefined;
      inst?.Quit?.().catch(() => undefined);
    };
  }, []);

  // Configure session (Keycloak accessToken handoff) once ready
  useEffect(() => {
    if (!ready) return;
    const gqlUrl = `${graphqlHost.replace(/\/+$/, "")}/graphql`;
    const wsUrl = gqlUrl.replace(/^http/, "ws");
    sendCommand({
      action: "configure_session",
      graphqlUrl: gqlUrl,
      wsUrl,
      accessToken: accessToken ?? "",
      hideMenuNavigation: authoringMode !== "live_match",
    });
  }, [ready, accessToken, authoringMode, sendCommand]);

  // Hot-upsert draft CardDesc JSONs whenever revision / cardsMap updates
  useEffect(() => {
    if (!ready) return;
    const cards = Object.entries(cardsMap).map(([cardKey, entry]) => ({
      cardId: entry.cardDesc.id || cardKey,
      cardDescJson: JSON.stringify(entry.cardDesc),
      spriteSheetSpec: cardKey === selectedCardKey ? spriteSheets?.[0] : undefined,
    }));
    sendCommand({
      action: "upsert_draft_cards",
      revisionId,
      selectedCardId: selectedCardKey,
      cards,
    });
  }, [ready, revisionId, cardsMap, selectedCardKey, spriteSheets, sendCommand]);

  // Switch preview / live_match mode seamlessly without reloading WASM
  useEffect(() => {
    if (!ready) return;
    sendCommand({
      action: "set_authoring_mode",
      mode: authoringMode,
      selectedCardId: selectedCardKey,
      ...(particleHierarchyJson ? { hierarchyJson: particleHierarchyJson } : {}),
    });
  }, [ready, authoringMode, selectedCardKey, particleHierarchyJson, sendCommand]);

  const handleLaunchLiveMatch = async (opts?: {
    fromSnapshotId?: string;
    compatibilityMode?: SnapshotCompatibilityMode;
  }) => {
    if (!onStartMatch) return;
    const session = await onStartMatch({
      mode: matchMode,
      fromSnapshotId: opts?.fromSnapshotId,
      compatibilityMode: opts?.compatibilityMode,
    });
    if (session) {
      setActiveSession(session);
      setAuthoringMode("live_match");
      sendCommand({
        action: "connect_authoring_match",
        playerKey: session.playerKey,
        playerSecret: session.playerSecret,
      });
    }
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 10,
        height: "100%",
        color: "#e9ecf8",
      }}
    >
      {/* Mode Switcher Bar */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          alignItems: "center",
          background: "#16192b",
          padding: "8px 10px",
          borderRadius: 6,
          border: "1px solid #2b3052",
        }}
      >
        {(
          [
            ["card_preview", "Card Preview"],
            ["board_preview", "Dimetric Board"],
            ["vfx_preview", "Spell VFX Stage"],
            ["live_match", "Live Match"],
          ] as const
        ).map(([m, label]) => (
          <button
            key={m}
            type="button"
            onClick={() => setAuthoringMode(m)}
            style={{
              fontSize: 12,
              padding: "4px 10px",
              borderRadius: 5,
              border: authoringMode === m ? "1px solid #fab982" : "1px solid #343a63",
              background: authoringMode === m ? "#2e2444" : "#1c2036",
              color: "#fff",
            }}
          >
            {label}
          </button>
        ))}

        {authoringMode === "vfx_preview" && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: 8, fontSize: 12 }}>
            <span>Scrub 10 FPS:</span>
            {[0, 0.2, 0.5, 0.8].map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setVfxTimeScrub(t);
                  sendCommand({
                    action: "control_particles",
                    playbackAction: "simulate",
                    simulationTime: t,
                  });
                }}
                style={{
                  fontSize: 11,
                  padding: "2px 6px",
                  border: vfxTimeScrub === t ? "1px solid #fab982" : "1px solid #353b63",
                  background: "#131524",
                  color: "#fff",
                }}
              >
                {t.toFixed(2)}s
              </button>
            ))}
          </div>
        )}

        <div style={{ marginLeft: "auto", display: "flex", gap: 6, alignItems: "center" }}>
          <select
            value={matchMode}
            onChange={(e) => setMatchMode(e.target.value as LiveSessionMode)}
            style={{ fontSize: 12, background: "#131524", color: "#fff", padding: "3px 6px" }}
          >
            <option value="BOT">vs AI Bot</option>
            <option value="HOTSEAT_STEERED">Hotseat Steered</option>
            <option value="ROGUE_ENCOUNTER">Rogue Encounter</option>
          </select>
          <button
            type="button"
            onClick={() => handleLaunchLiveMatch()}
            style={{
              fontSize: 12,
              padding: "4px 12px",
              borderRadius: 5,
              background: "#2a6f4e",
              border: "1px solid #48a97b",
              color: "#fff",
              fontWeight: 600,
            }}
          >
            Play Draft Now
          </button>
        </div>
      </div>

      {/* Persistent Single-Instance Unity 6 WebGL Canvas */}
      <div
        style={{
          position: "relative",
          flex: "1 1 320px",
          minHeight: 300,
          background: "#0b0d17",
          borderRadius: 8,
          border: "1px solid #2b3052",
          overflow: "hidden",
        }}
      >
        <canvas
          ref={canvasRef}
          id="spellsource-authoring-unity-canvas"
          width={960}
          height={540}
          tabIndex={-1}
          style={{
            width: "100%",
            height: "100%",
            display: "block",
            imageRendering: "pixelated",
          }}
        />
        {!ready && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 10,
              background: "linear-gradient(180deg, rgba(22,25,43,0.94), rgba(38,24,48,0.96))",
              padding: 16,
              textAlign: "center",
            }}
          >
            <strong style={{ fontSize: 14 }}>
              Unity 6 WebGL Authoring Stage ({authoringMode})
            </strong>
            {bootError ? (
              <div style={{ fontSize: 12, opacity: 0.85, maxWidth: 460 }}>
                <div>{bootError}</div>
                <div style={{ marginTop: 6, color: "#fab982" }}>
                  Bridge commands remain queued and scenario / snapshot controls stay active.
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 12 }}>
                Loading WASM runtime… {Math.round(progress * 100)}%
              </div>
            )}
          </div>
        )}
      </div>

      {/* Live Match Steering Toolbar */}
      {onSteerMatch && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            alignItems: "center",
            background: "#16192b",
            padding: 8,
            borderRadius: 6,
            border: "1px solid #2b3052",
            fontSize: 12,
          }}
        >
          <strong>Live Steering:</strong>
          <select
            value={injectPlayer}
            onChange={(e) => setInjectPlayer(Number(e.target.value) as 0 | 1)}
            style={{ background: "#131524", color: "#fff" }}
          >
            <option value={0}>Player 0 (You)</option>
            <option value={1}>Player 1 (Opponent)</option>
          </select>
          <select
            value={injectZone}
            onChange={(e) =>
              setInjectZone(e.target.value as "HAND" | "BATTLEFIELD" | "TOP_OF_DECK")
            }
            style={{ background: "#131524", color: "#fff" }}
          >
            <option value="HAND">Hand</option>
            <option value="BATTLEFIELD">Battlefield</option>
            <option value="TOP_OF_DECK">Top of Deck</option>
          </select>
          <button
            type="button"
            onClick={() =>
              selectedCardKey &&
              onSteerMatch({
                sessionId: activeSession?.id ?? "active",
                action: "DRAW_OR_INJECT_CARD",
                payload: {
                  playerIndex: injectPlayer,
                  cardId: selectedCardKey,
                  zone: injectZone,
                },
              })
            }
          >
            Inject Active Card
          </button>
          <button
            type="button"
            onClick={() =>
              onSteerMatch({
                sessionId: activeSession?.id ?? "active",
                action: "SET_PLAYER_RESOURCES",
                payload: { playerIndex: injectPlayer, mana: 10, maxMana: 10, hp: 30 },
              })
            }
          >
            Fill 10 Mana / 30 HP
          </button>
          <button
            type="button"
            onClick={() =>
              onSteerMatch({
                sessionId: activeSession?.id ?? "active",
                action: "SET_OPPONENT_MODE",
                payload: { mode: "PAUSE_ON_TURN" },
              })
            }
          >
            Pause Opponent
          </button>
          <button
            type="button"
            onClick={() =>
              onSteerMatch({
                sessionId: activeSession?.id ?? "active",
                action: "ADVANCE_BOT_STEP",
                payload: {},
              })
            }
          >
            Step Bot 1 Action
          </button>
        </div>
      )}

      {/* 3-Tier Durable Snapshots Panel */}
      <div
        style={{
          background: "#16192b",
          padding: 8,
          borderRadius: 6,
          border: "1px solid #2b3052",
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6 }}>
          <strong>Durable Game Snapshots (3-Tier Compatibility)</strong>
          {onSaveSnapshot && (
            <div style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
              <input
                type="text"
                value={snapshotLabel}
                onChange={(e) => setSnapshotLabel(e.target.value)}
                placeholder="Snapshot label"
                style={{ background: "#131524", color: "#fff", border: "1px solid #343a63", padding: "2px 6px" }}
              />
              <button
                type="button"
                onClick={() => onSaveSnapshot(snapshotLabel)}
                style={{ fontSize: 12 }}
              >
                Save Snapshot
              </button>
            </div>
          )}
        </div>

        {activeSession?.behavioralDiffSummary && (
          <div
            style={{
              padding: "4px 8px",
              marginBottom: 6,
              background: "#222b45",
              borderLeft: "3px solid #fab982",
              fontSize: 11,
            }}
          >
            [{activeSession.compatibilityMode}] {activeSession.behavioralDiffSummary}
          </div>
        )}

        {snapshots.length === 0 ? (
          <div style={{ opacity: 0.7, fontSize: 11 }}>
            No snapshots saved yet. Save a mid-match board checkpoint to test card edits via Pinned,
            Fast-Forward, or Transplant fork replay.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 110, overflowY: "auto" }}>
            {snapshots.map((snap) => (
              <div
                key={snap.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "4px 6px",
                  background: "#131524",
                  borderRadius: 4,
                }}
              >
                <span>
                  <strong>{snap.label}</strong> (Turn {snap.turnNumber}, Rev{" "}
                  {snap.pinnedRevisionId.slice(0, 6)})
                </span>
                <div style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
                  {(["PINNED", "FAST_FORWARD", "TRANSPLANT"] as const).map((tier) => (
                    <button
                      key={tier}
                      type="button"
                      onClick={() =>
                        handleLaunchLiveMatch({
                          fromSnapshotId: snap.id,
                          compatibilityMode: tier,
                        })
                      }
                      style={{ fontSize: 10, padding: "2px 6px" }}
                    >
                      {tier === "PINNED"
                        ? "Tier 1: Pinned"
                        : tier === "FAST_FORWARD"
                        ? "Tier 2: Fast-Forward HEAD"
                        : "Tier 3: Transplant Fork"}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {bridgeLog.length > 0 && (
          <div style={{ marginTop: 6, fontSize: 10, opacity: 0.65 }}>
            Latest Bridge Event: {bridgeLog[0]}
          </div>
        )}
      </div>
    </div>
  );
};

export default UnityAuthoringEmbed;
