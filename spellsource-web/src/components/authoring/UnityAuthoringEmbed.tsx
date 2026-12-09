import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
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
import {
  UnityBridgeController,
  getSharedUnityBridgeController,
  normalizeUnityBridgeCommand,
  type NormalizedUnityBridgeCommand,
  type SpellsourceUnityInstance,
  type UnityAuthoringMode,
  type UnityBridgeTelemetry,
  type UnityStageMirrorState,
} from "./UnityBridgeController";

export type {
  NormalizedUnityBridgeCommand,
  SpellsourceUnityInstance,
  UnityAuthoringMode,
  UnityBridgeTelemetry,
  UnityStageMirrorState,
};

export type SideCanvasDockMode = "docked" | "maximized" | "collapsed";

export interface DeclarativeWebglCommandEnvelope {
  id?: string;
  command: Record<string, unknown>;
}

export interface UnityAuthoringCanvasHandle {
  dispatchCommand: (payload: Record<string, unknown>) => boolean;
  dispatchBatch: (payloads: Record<string, unknown>[]) => boolean[];
  captureScreenshotDataUrl: () => string;
  getTelemetry: () => UnityBridgeTelemetry;
  getQueuedCommands: () => NormalizedUnityBridgeCommand[];
  getStageState: () => UnityStageMirrorState;
}

const FALLBACK_STAGE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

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

/**
 * Dispatches a normalized command to the active UnityBridgeController (queueing
 * durably in FIFO order while WASM is booting), or directly to an externally
 * pre-attached `window.__spellsourceUnityInstance` when no embed lifecycle is active.
 */
export function dispatchUnityBridgeCommand(payload: Record<string, unknown>): boolean {
  if (typeof window === "undefined") return false;
  const shared = getSharedUnityBridgeController();
  if (shared.isManagingLifecycle() || shared.getTelemetry().ready) {
    return shared.dispatchCommand(payload);
  }
  const inst = window.__spellsourceUnityInstance;
  if (inst && typeof inst.SendMessage === "function") {
    const normalized = normalizeUnityBridgeCommand(payload);
    inst.SendMessage(
      "UnityWebComponentBridge",
      "ExecuteBridgeCommandJson",
      JSON.stringify(normalized)
    );
    return true;
  }
  return shared.dispatchCommand(payload);
}

function paintFallbackStageTo2dCanvas(
  canvas: HTMLCanvasElement | null,
  stage: UnityStageMirrorState,
  telemetry: UnityBridgeTelemetry
): void {
  if (!canvas || telemetry.ready) return;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#0b0d17";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = "#2b3052";
    ctx.lineWidth = 2;
    ctx.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);

    ctx.fillStyle = "#fab982";
    ctx.font = "16px monospace";
    ctx.fillText(
      `Spellsource Stage [${stage.activeMode}] ${
        telemetry.matchConnected ? "LIVE" : `Queued:${telemetry.queuedCommandCount}`
      }`,
      24,
      36
    );

    ctx.fillStyle = "#e9ecf8";
    ctx.font = "13px monospace";
    ctx.fillText(
      `Opponent: ${stage.opponentHero.name} (${stage.opponentHero.hp} HP / ${stage.opponentHero.mana} Mana)`,
      24,
      68
    );
    ctx.fillText(
      `Friendly: ${stage.friendlyHero.name} (${stage.friendlyHero.hp} HP / ${stage.friendlyHero.mana} Mana)`,
      24,
      canvas.height - 28
    );

    stage.boardEntities.slice(0, 6).forEach((entity, idx) => {
      const x = 24 + idx * 148;
      const y = entity.owner === 1 ? 96 : 320;
      ctx.fillStyle = entity.owner === 1 ? "#2b1c2d" : "#1c2b38";
      ctx.fillRect(x, y, 136, 76);
      ctx.strokeStyle = entity.taunt ? "#fab982" : "#4a5588";
      ctx.strokeRect(x, y, 136, 76);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(entity.name.slice(0, 14), x + 8, y + 26);
      ctx.fillText(
        `${entity.attack ?? 0}/${entity.hp ?? 0} (${entity.manaCost ?? 0})`,
        x + 8,
        y + 52
      );
    });
  } catch {
    // Ignore if canvas already has a WebGL context attached
  }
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
  controller?: UnityBridgeController;
  autoSyncPropsToBridge?: boolean;
  pendingWebglCommands?: Array<DeclarativeWebglCommandEnvelope | Record<string, unknown>>;
  onWebglCommandsConsumed?: (count: number) => void;
  onTelemetryChange?: (telemetry: UnityBridgeTelemetry) => void;
  dockMode?: SideCanvasDockMode;
  onDockModeChange?: (mode: SideCanvasDockMode) => void;
  forceStageMirror?: boolean;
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

export const UnityAuthoringEmbed = forwardRef<
  UnityAuthoringCanvasHandle,
  UnityAuthoringEmbedProps
>(function UnityAuthoringEmbedInner(
  {
    revisionId,
    cardsMap,
    selectedCardKey,
    accessToken,
    snapshots = [],
    spriteSheets,
    particleHierarchyJson,
    initialMode = "card_preview",
    controller: externalController,
    autoSyncPropsToBridge = true,
    pendingWebglCommands,
    onWebglCommandsConsumed,
    onTelemetryChange,
    dockMode,
    onDockModeChange,
    forceStageMirror = false,
    onStartMatch,
    onSteerMatch,
    onSaveSnapshot,
  },
  ref
) {
  const bridge = useMemo(
    () => externalController ?? getSharedUnityBridgeController(),
    [externalController]
  );

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const consumedCommandKeysRef = useRef<Set<string>>(new Set());
  const onTelemetryChangeRef = useRef(onTelemetryChange);
  onTelemetryChangeRef.current = onTelemetryChange;

  const [telemetry, setTelemetry] = useState<UnityBridgeTelemetry>(() =>
    bridge.getTelemetry()
  );
  const [stageState, setStageState] = useState<UnityStageMirrorState>(() =>
    bridge.getStageState()
  );
  const [authoringMode, setAuthoringMode] = useState<UnityAuthoringMode>(initialMode);
  const [matchMode, setMatchMode] = useState<LiveSessionMode>("BOT");
  const [progress, setProgress] = useState(0);
  const [bootError, setBootError] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<AuthoringLiveSession | null>(null);
  const [injectZone, setInjectZone] = useState<"HAND" | "BATTLEFIELD" | "TOP_OF_DECK">(
    "HAND"
  );
  const [injectPlayer, setInjectPlayer] = useState<0 | 1>(0);
  const [snapshotLabel, setSnapshotLabel] = useState("Mid-Turn Checkpoint");
  const [vfxTimeScrub, setVfxTimeScrub] = useState(0.6);
  const [bridgeLog, setBridgeLog] = useState<string[]>([]);
  const [show2dMirrorToggle, setShow2dMirrorToggle] = useState<boolean>(forceStageMirror);
  const [lastScreenshotPreview, setLastScreenshotPreview] = useState<string | null>(null);

  useEffect(() => {
    setShow2dMirrorToggle(forceStageMirror);
  }, [forceStageMirror]);

  const pushLog = useCallback((line: string) => {
    setBridgeLog((prev) =>
      [`[${new Date().toLocaleTimeString()}] ${line}`, ...prev].slice(0, 10)
    );
  }, []);

  const sendCommand = useCallback(
    (payload: Record<string, unknown>): boolean => {
      const normalized = normalizeUnityBridgeCommand(payload);
      const sent = bridge.dispatchCommand(normalized);
      pushLog(
        `${sent ? "Sent" : "Queued"} ${String(normalized.action)}${
          normalized.mode ? `: ${String(normalized.mode)}` : ""
        }`
      );
      return sent;
    },
    [bridge, pushLog]
  );

  const captureScreenshotDataUrl = useCallback((): string => {
    const canvas = canvasRef.current;
    paintFallbackStageTo2dCanvas(canvas, bridge.getStageState(), bridge.getTelemetry());
    if (canvas && typeof canvas.toDataURL === "function") {
      try {
        const dataUrl = canvas.toDataURL("image/png");
        if (typeof dataUrl === "string" && dataUrl.startsWith("data:image/")) {
          return dataUrl;
        }
      } catch {
        // Fallback below when canvas context restricts readback
      }
    }
    return FALLBACK_STAGE_PNG_DATA_URL;
  }, [bridge]);

  useImperativeHandle(
    ref,
    () => ({
      dispatchCommand: (payload: Record<string, unknown>) => sendCommand(payload),
      dispatchBatch: (payloads: Record<string, unknown>[]) =>
        payloads.map((cmd) => sendCommand(cmd)),
      captureScreenshotDataUrl,
      getTelemetry: () => bridge.getTelemetry(),
      getQueuedCommands: () => bridge.getQueuedCommands(),
      getStageState: () => bridge.getStageState(),
    }),
    [bridge, captureScreenshotDataUrl, sendCommand]
  );

  // Subscribe to bidirectional bridge telemetry & window events
  useEffect(() => {
    bridge.beginBootLifecycle();
    const detachWindow = bridge.attachToWindow();
    const unsubscribe = bridge.subscribe((nextTelemetry, nextStage) => {
      setTelemetry(nextTelemetry);
      setStageState(nextStage);
      setAuthoringMode(nextTelemetry.activeMode);
      onTelemetryChangeRef.current?.(nextTelemetry);
    });

    return () => {
      unsubscribe();
      detachWindow();
      bridge.endBootLifecycle();
    };
  }, [bridge]);

  // Keep session configuration updated on controller so ready flush sends configure_session first
  useEffect(() => {
    const gqlUrl = `${graphqlHost.replace(/\/+$/, "")}/graphql`;
    const wsUrl = gqlUrl.replace(/^http/, "ws");
    bridge.setSessionConfig({
      graphqlUrl: gqlUrl,
      wsUrl,
      accessToken: accessToken ?? "",
      hideMenuNavigation: authoringMode !== "live_match",
    });
  }, [bridge, accessToken, authoringMode]);

  // Mount Unity WebGL WASM instance ONCE and keep warm across mode & tab changes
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
        bridge.attachUnityInstance(typedInstance);
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          setBootError(msg);
          bridge.setBootError(msg);
        }
      }
    })();

    return () => {
      cancelled = true;
      const inst = window.__spellsourceUnityInstance;
      window.__spellsourceUnityInstance = undefined;
      bridge.attachUnityInstance(null);
      inst?.Quit?.().catch(() => undefined);
    };
  }, [bridge]);

  // Hot-upsert draft CardDesc JSONs (queued durably during boot, sent live when ready)
  useEffect(() => {
    if (!autoSyncPropsToBridge) return;
    const entries = Object.entries(cardsMap);
    if (entries.length === 0) return;
    const cards = entries.map(([cardKey, entry]) => ({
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
  }, [
    autoSyncPropsToBridge,
    revisionId,
    cardsMap,
    selectedCardKey,
    spriteSheets,
    sendCommand,
  ]);

  // Sync initialMode prop changes from external workspace controls
  useEffect(() => {
    setAuthoringMode(initialMode);
  }, [initialMode]);

  // Switch preview / live_match mode seamlessly (queued during boot, sent live when ready)
  useEffect(() => {
    if (!autoSyncPropsToBridge) return;
    sendCommand({
      action: "set_authoring_mode",
      mode: authoringMode,
      selectedCardId: selectedCardKey,
      ...(particleHierarchyJson ? { hierarchyJson: particleHierarchyJson } : {}),
    });
  }, [
    autoSyncPropsToBridge,
    authoringMode,
    selectedCardKey,
    particleHierarchyJson,
    sendCommand,
  ]);

  // Declarative pendingWebglCommands prop support
  useEffect(() => {
    if (!pendingWebglCommands || pendingWebglCommands.length === 0) return;
    let consumed = 0;
    pendingWebglCommands.forEach((item, index) => {
      const isEnvelope =
        "command" in item &&
        item.command &&
        typeof item.command === "object" &&
        !("action" in item);
      const rawCmd = isEnvelope
        ? (item as DeclarativeWebglCommandEnvelope).command
        : (item as Record<string, unknown>);
      const key =
        isEnvelope && typeof (item as DeclarativeWebglCommandEnvelope).id === "string"
          ? (item as DeclarativeWebglCommandEnvelope).id!
          : `${index}:${JSON.stringify(rawCmd)}`;
      if (consumedCommandKeysRef.current.has(key)) return;
      consumedCommandKeysRef.current.add(key);
      sendCommand(rawCmd);
      consumed += 1;
    });
    if (consumed > 0) {
      onWebglCommandsConsumed?.(consumed);
    }
  }, [pendingWebglCommands, onWebglCommandsConsumed, sendCommand]);

  // Keep 2D canvas mirror painted whenever fallback stage updates
  useEffect(() => {
    paintFallbackStageTo2dCanvas(canvasRef.current, stageState, telemetry);
  }, [stageState, telemetry]);

  const handleModeButtonClick = (nextMode: UnityAuthoringMode) => {
    setAuthoringMode(nextMode);
    if (!autoSyncPropsToBridge) {
      sendCommand({
        action: "set_authoring_mode",
        mode: nextMode,
        selectedCardId: selectedCardKey,
        ...(particleHierarchyJson ? { hierarchyJson: particleHierarchyJson } : {}),
      });
    }
  };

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
        matchType: matchMode === "BOT" ? "AI" : "DRAFT",
      });
    }
  };

  const selectedCardEntry = selectedCardKey ? cardsMap[selectedCardKey] : undefined;
  const spotlightCard = useMemo(() => {
    if (selectedCardEntry) {
      const d = selectedCardEntry.cardDesc;
      const isWeapon = (d.type ?? "MINION").toUpperCase() === "WEAPON";
      return {
        id: d.id || selectedCardKey || "card",
        name: d.name || selectedCardKey || "Untitled Card",
        cardType: (d.type || "MINION").toUpperCase(),
        manaCost: d.baseManaCost ?? 0,
        attack: isWeapon ? d.damage : d.baseAttack,
        hp: isWeapon ? d.durability : d.baseHp,
        description: d.description ?? "",
        spriteNamed: d.art?.sprite?.named,
      };
    }
    const stagedFirst = stageState.stagedCards[0];
    if (stagedFirst) {
      return {
        id: stagedFirst.id,
        name: stagedFirst.name,
        cardType: stagedFirst.cardType,
        manaCost: stagedFirst.manaCost ?? 0,
        attack: stagedFirst.attack,
        hp: stagedFirst.hp,
        description: stagedFirst.description ?? "",
        spriteNamed: stagedFirst.spriteNamed,
      };
    }
    return null;
  }, [selectedCardEntry, selectedCardKey, stageState.stagedCards]);

  const opponentMinions = useMemo(
    () => stageState.boardEntities.filter((e) => e.owner === 1),
    [stageState.boardEntities]
  );
  const friendlyMinions = useMemo(
    () => stageState.boardEntities.filter((e) => e.owner === 0),
    [stageState.boardEntities]
  );

  const isCollapsed = dockMode === "collapsed";
  const showLiveStageMirror = !telemetry.ready || show2dMirrorToggle;

  return (
    <div
      data-testid="unity-authoring-embed-root"
      data-dock-mode={dockMode ?? "maximized"}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: isCollapsed ? 0 : 10,
        height: "100%",
        color: "#e9ecf8",
      }}
    >
      {/* Side-Canvas Header & Dock Strip (stays visible even when collapsed!) */}
      {dockMode && onDockModeChange && (
        <div
          data-testid="webgl-side-canvas-header"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "6px 10px",
            background: "#14182b",
            border: "1px solid #2b3052",
            borderRadius: 6,
            fontSize: 12,
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <strong style={{ color: "#fab982" }}>Battlefield Canvas</strong>
            <span
              data-testid="webgl-telemetry-mode-badge"
              style={{
                fontSize: 10,
                padding: "1px 6px",
                borderRadius: 8,
                background: "#252b4d",
                color: "#cfd5f0",
              }}
            >
              {telemetry.activeMode}
            </span>
            <span
              data-testid="webgl-telemetry-ready-badge"
              style={{
                fontSize: 10,
                padding: "1px 6px",
                borderRadius: 8,
                background: telemetry.ready ? "#17332a" : "#2e2444",
                color: telemetry.ready ? "#a8f0c6" : "#fab982",
              }}
            >
              {telemetry.ready
                ? `WASM Ready${telemetry.fps !== null ? ` · ${Math.round(telemetry.fps)} FPS` : ""}`
                : `2D Stage (${telemetry.queuedCommandCount} queued)`}
            </span>
            {(telemetry.matchConnected || stageState.match.connecting) && (
              <span
                data-testid="webgl-match-connection-badge"
                style={{
                  fontSize: 10,
                  padding: "1px 6px",
                  borderRadius: 8,
                  background: telemetry.matchConnected ? "#1b4332" : "#3a2e1d",
                  color: telemetry.matchConnected ? "#95d5b2" : "#ffd166",
                }}
              >
                {telemetry.matchConnected ? "Match Connected" : "Match Connecting"} (
                {stageState.match.matchKind})
              </span>
            )}
          </div>

          <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
            {dockMode !== "docked" && (
              <button
                type="button"
                data-testid="side-canvas-dock-btn"
                onClick={() => onDockModeChange("docked")}
                style={{
                  fontSize: 11,
                  padding: "2px 8px",
                  borderRadius: 4,
                  background: "#1e2340",
                  border: "1px solid #3c4473",
                  color: "#e9ecf8",
                  cursor: "pointer",
                }}
              >
                Dock
              </button>
            )}
            {dockMode !== "maximized" && (
              <button
                type="button"
                data-testid="side-canvas-maximize-btn"
                onClick={() => onDockModeChange("maximized")}
                style={{
                  fontSize: 11,
                  padding: "2px 8px",
                  borderRadius: 4,
                  background: "#1e2340",
                  border: "1px solid #3c4473",
                  color: "#e9ecf8",
                  cursor: "pointer",
                }}
              >
                Maximize
              </button>
            )}
            <button
              type="button"
              data-testid="side-canvas-collapse-toggle-btn"
              onClick={() =>
                onDockModeChange(dockMode === "collapsed" ? "docked" : "collapsed")
              }
              style={{
                fontSize: 11,
                padding: "2px 8px",
                borderRadius: 4,
                background: dockMode === "collapsed" ? "#fab982" : "#1e2340",
                border: "1px solid #3c4473",
                color: dockMode === "collapsed" ? "#131524" : "#e9ecf8",
                fontWeight: dockMode === "collapsed" ? 700 : 400,
                cursor: "pointer",
              }}
            >
              {dockMode === "collapsed" ? "Expand Canvas" : "Collapse"}
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Body Wrapper: NEVER unmounts <canvas> so WASM stays alive! */}
      <div
        data-testid="webgl-persistent-body"
        style={
          isCollapsed
            ? {
                height: 0,
                overflow: "hidden",
                opacity: 0,
                pointerEvents: "none",
                display: "flex",
                flexDirection: "column",
              }
            : {
                display: "flex",
                flexDirection: "column",
                gap: 10,
                flex: 1,
                minHeight: 0,
              }
        }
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
              data-testid={`webgl-mode-btn-${m}`}
              onClick={() => handleModeButtonClick(m)}
              style={{
                fontSize: 12,
                padding: "4px 10px",
                borderRadius: 5,
                border: authoringMode === m ? "1px solid #fab982" : "1px solid #343a63",
                background: authoringMode === m ? "#2e2444" : "#1c2036",
                color: "#fff",
                cursor: "pointer",
              }}
            >
              {label}
            </button>
          ))}

          {authoringMode === "vfx_preview" && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                marginLeft: 8,
                fontSize: 12,
              }}
            >
              <span>Scrub 10 FPS:</span>
              {[0, 0.2, 0.5, 0.8].map((t) => (
                <button
                  key={t}
                  type="button"
                  data-testid={`webgl-vfx-scrub-${t}`}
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
                    cursor: "pointer",
                  }}
                >
                  {t.toFixed(2)}s
                </button>
              ))}
            </div>
          )}

          <div
            style={{
              marginLeft: "auto",
              display: "flex",
              gap: 6,
              alignItems: "center",
              flexWrap: "wrap",
            }}
          >
            <button
              type="button"
              data-testid="webgl-toggle-2d-mirror-btn"
              onClick={() => setShow2dMirrorToggle((prev) => !prev)}
              style={{
                fontSize: 11,
                padding: "3px 8px",
                borderRadius: 4,
                background: show2dMirrorToggle ? "#2e2444" : "#131524",
                border: "1px solid #353b63",
                color: "#cfd5f0",
                cursor: "pointer",
              }}
            >
              {show2dMirrorToggle ? "Hide 2D Mirror" : "2D Stage Mirror"}
            </button>
            <button
              type="button"
              data-testid="webgl-capture-screenshot-btn"
              onClick={() => {
                const url = captureScreenshotDataUrl();
                setLastScreenshotPreview(url);
              }}
              style={{
                fontSize: 11,
                padding: "3px 8px",
                borderRadius: 4,
                background: "#131524",
                border: "1px solid #353b63",
                color: "#cfd5f0",
                cursor: "pointer",
              }}
            >
              Capture PNG
            </button>
            <select
              aria-label="Live match mode"
              value={matchMode}
              onChange={(e) => setMatchMode(e.target.value as LiveSessionMode)}
              style={{
                fontSize: 12,
                background: "#131524",
                color: "#fff",
                padding: "3px 6px",
              }}
            >
              <option value="BOT">vs AI Bot</option>
              <option value="HOTSEAT_STEERED">Hotseat Steered</option>
              <option value="ROGUE_ENCOUNTER">Rogue Encounter</option>
            </select>
            <button
              type="button"
              data-testid="webgl-play-draft-now-btn"
              onClick={() => void handleLaunchLiveMatch()}
              style={{
                fontSize: 12,
                padding: "4px 12px",
                borderRadius: 5,
                background: "#2a6f4e",
                border: "1px solid #48a97b",
                color: "#fff",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Play Draft Now
            </button>
          </div>
        </div>

        {/* Persistent Single-Instance Unity 6 WebGL Canvas + Interactive 2D Stage Fallback */}
        <div
          style={{
            position: "relative",
            flex: "1 1 300px",
            minHeight: 280,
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

          {showLiveStageMirror && (
            <div
              data-testid="webgl-live-stage-mirror"
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                gap: 8,
                background:
                  "linear-gradient(180deg, rgba(16,19,34,0.95) 0%, rgba(26,20,38,0.96) 100%)",
                padding: 12,
                overflowY: "auto",
              }}
            >
              {/* Top Telemetry &Opponent Row */}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                  fontSize: 11,
                  borderBottom: "1px solid #2b3052",
                  paddingBottom: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong>
                    Unity 6 Battlefield Stage ({stageState.activeMode})
                  </strong>
                  {stageState.sceneDomTitle && (
                    <span
                      data-testid="stage-scene-dom-title"
                      style={{
                        padding: "1px 6px",
                        borderRadius: 4,
                        background: "#262d52",
                        color: "#9ec4f0",
                      }}
                    >
                      Scene: {stageState.sceneDomTitle} (Step {stageState.sceneDomStep})
                    </span>
                  )}
                  {telemetry.spriteMeasurements && (
                    <span
                      data-testid="stage-sprite-measurements"
                      style={{
                        padding: "1px 6px",
                        borderRadius: 4,
                        background: "#222944",
                        color: "#fab982",
                      }}
                    >
                      Sprite {telemetry.spriteMeasurements.widthPx ?? 64}x
                      {telemetry.spriteMeasurements.heightPx ?? 64} @{" "}
                      {telemetry.spriteMeasurements.pixelsPerUnit ?? 50} PPU
                    </span>
                  )}
                </div>

                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <button
                    type="button"
                    data-testid="stage-step-scene-btn"
                    onClick={() => sendCommand({ action: "step_scene_dom", steps: 1 })}
                    style={{
                      fontSize: 10,
                      padding: "2px 6px",
                      background: "#1c2036",
                      border: "1px solid #353b63",
                      color: "#fff",
                      cursor: "pointer",
                    }}
                  >
                    Step Scene
                  </button>
                  <button
                    type="button"
                    data-testid="stage-clear-scene-btn"
                    onClick={() => sendCommand({ action: "clear_scene_dom" })}
                    style={{
                      fontSize: 10,
                      padding: "2px 6px",
                      background: "#1c2036",
                      border: "1px solid #353b63",
                      color: "#fff",
                      cursor: "pointer",
                    }}
                  >
                    Clear Scene
                  </button>
                  <button
                    type="button"
                    data-testid="stage-ping-btn"
                    onClick={() => sendCommand({ action: "ping" })}
                    style={{
                      fontSize: 10,
                      padding: "2px 6px",
                      background: "#1c2036",
                      border: "1px solid #353b63",
                      color: "#fff",
                      cursor: "pointer",
                    }}
                  >
                    Ping
                  </button>
                </div>
              </div>

              {/* Opponent Battlefield Half */}
              <div
                data-testid="stage-opponent-zone"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  background: "rgba(19, 21, 36, 0.72)",
                  padding: "6px 10px",
                  borderRadius: 6,
                  border: "1px solid #2b3052",
                  fontSize: 11,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>
                    Opponent: <strong>{stageState.opponentHero.name}</strong>
                  </span>
                  <span>
                    {stageState.opponentHero.hp} HP
                    {stageState.opponentHero.armor > 0
                      ? ` (+${stageState.opponentHero.armor} Armor)`
                      : ""}{" "}
                    · {stageState.opponentHero.mana}/{stageState.opponentHero.maxMana} Mana
                  </span>
                </div>
                {opponentMinions.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {opponentMinions.map((m) => (
                      <div
                        key={m.id}
                        data-testid={`stage-entity-${m.id}`}
                        style={{
                          padding: "4px 8px",
                          borderRadius: 5,
                          background: "#281b2e",
                          border: m.taunt ? "1px solid #fab982" : "1px solid #493657",
                        }}
                      >
                        <strong>{m.name}</strong>{" "}
                        <span>
                          {m.attack ?? 0}/{m.hp ?? 0}
                        </span>
                        {m.taunt && <span style={{ marginLeft: 4, color: "#fab982" }}>[Guard]</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Center Stage: Staged Card Spotlight + Active VFX Timeline + Match Badge */}
              <div
                style={{
                  display: "flex",
                  gap: 10,
                  alignItems: "stretch",
                  justifyContent: "center",
                  flexWrap: "wrap",
                }}
              >
                {spotlightCard && (
                  <div
                    data-testid="stage-spotlight-card"
                    style={{
                      flex: "0 1 260px",
                      background: "#171c33",
                      border: "1px solid #485288",
                      borderRadius: 8,
                      padding: 10,
                      fontSize: 12,
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span
                        style={{
                          background: "#2a4478",
                          padding: "1px 7px",
                          borderRadius: 10,
                          fontWeight: 700,
                          fontSize: 11,
                        }}
                      >
                        {spotlightCard.manaCost} Mana
                      </span>
                      <span style={{ fontSize: 10, opacity: 0.75 }}>{spotlightCard.cardType}</span>
                    </div>
                    <strong style={{ fontSize: 13, color: "#fab982" }}>
                      {spotlightCard.name}
                    </strong>
                    {spotlightCard.description && (
                      <div style={{ fontSize: 11, opacity: 0.88 }}>{spotlightCard.description}</div>
                    )}
                    {(spotlightCard.attack !== undefined || spotlightCard.hp !== undefined) && (
                      <div
                        style={{
                          marginTop: "auto",
                          display: "flex",
                          justifyContent: "space-between",
                          fontWeight: 700,
                          fontSize: 11,
                          paddingTop: 4,
                        }}
                      >
                        <span style={{ color: "#ffd166" }}>ATK {spotlightCard.attack ?? 0}</span>
                        <span style={{ color: "#ef476f" }}>HP {spotlightCard.hp ?? 0}</span>
                      </div>
                    )}
                  </div>
                )}

                {(stageState.vfx.hierarchyLoaded || stageState.activeMode === "vfx_preview") && (
                  <div
                    data-testid="stage-vfx-timeline-card"
                    style={{
                      flex: "0 1 250px",
                      background: "#1d1833",
                      border: "1px solid #5e4b8b",
                      borderRadius: 8,
                      padding: 10,
                      fontSize: 11,
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <strong style={{ color: "#d8b4f8" }}>
                      Particle VFX ({stageState.vfx.effectCategory})
                    </strong>
                    <div>
                      Timeline: <strong>{stageState.vfx.playbackAction}</strong> @{" "}
                      <code>{stageState.vfx.simulationTime.toFixed(2)}s</code> (10 FPS)
                    </div>
                    <div>
                      Emitters:{" "}
                      {stageState.vfx.emitterNames.length > 0
                        ? stageState.vfx.emitterNames.join(", ")
                        : "Awaiting hierarchy JSON"}
                    </div>
                  </div>
                )}

                {(stageState.match.connecting ||
                  stageState.match.connected ||
                  stageState.activeMode === "live_match") && (
                  <div
                    data-testid="stage-match-status-card"
                    style={{
                      flex: "0 1 240px",
                      background: "#142724",
                      border: "1px solid #3c6e71",
                      borderRadius: 8,
                      padding: 10,
                      fontSize: 11,
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <strong style={{ color: "#95d5b2" }}>
                      {stageState.match.connected
                        ? "Live Match Connected"
                        : stageState.match.connecting
                        ? "Match Session Handshake Queued"
                        : "Live Match Stage Ready"}
                    </strong>
                    <div>Kind: {stageState.match.matchKind}</div>
                    {stageState.match.playerKey && (
                      <div>
                        Player Key: <code>{stageState.match.playerKey}</code>
                      </div>
                    )}
                    {stageState.match.roomCode && (
                      <div>
                        Room: <code>{stageState.match.roomCode}</code>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Friendly Battlefield Half + WASM Boot Progress Footer */}
              <div
                data-testid="stage-friendly-zone"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  background: "rgba(19, 21, 36, 0.72)",
                  padding: "6px 10px",
                  borderRadius: 6,
                  border: "1px solid #2b3052",
                  fontSize: 11,
                }}
              >
                {friendlyMinions.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {friendlyMinions.map((m) => (
                      <div
                        key={m.id}
                        data-testid={`stage-entity-${m.id}`}
                        style={{
                          padding: "4px 8px",
                          borderRadius: 5,
                          background: "#1a2b3c",
                          border: m.taunt ? "1px solid #fab982" : "1px solid #365775",
                        }}
                      >
                        <strong>{m.name}</strong>{" "}
                        <span>
                          {m.attack ?? 0}/{m.hp ?? 0}
                        </span>
                        {m.taunt && <span style={{ marginLeft: 4, color: "#fab982" }}>[Guard]</span>}
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                  <span>
                    Friendly: <strong>{stageState.friendlyHero.name}</strong> (
                    {stageState.friendlyHero.hp} HP · {stageState.friendlyHero.mana}/
                    {stageState.friendlyHero.maxMana} Mana)
                  </span>
                  <span style={{ color: "#fab982" }}>
                    {telemetry.ready
                      ? "2D Stage Mirror Active (WASM Running)"
                      : bootError
                      ? `${bootError} — ${telemetry.queuedCommandCount} command(s) queued`
                      : `Loading WASM runtime… ${Math.round(progress * 100)}% (${telemetry.queuedCommandCount} queued)`}
                  </span>
                </div>
              </div>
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
              aria-label="Steering target player"
              value={injectPlayer}
              onChange={(e) => setInjectPlayer(Number(e.target.value) as 0 | 1)}
              style={{ background: "#131524", color: "#fff" }}
            >
              <option value={0}>Player 0 (You)</option>
              <option value={1}>Player 1 (Opponent)</option>
            </select>
            <select
              aria-label="Steering target zone"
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
                void onSteerMatch({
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
                void onSteerMatch({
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
                void onSteerMatch({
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
                void onSteerMatch({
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
                  style={{
                    background: "#131524",
                    color: "#fff",
                    border: "1px solid #343a63",
                    padding: "2px 6px",
                  }}
                />
                <button
                  type="button"
                  onClick={() => void onSaveSnapshot(snapshotLabel)}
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
              No snapshots saved yet. Save a mid-match board checkpoint to test card edits via
              Pinned, Fast-Forward, or Transplant fork replay.
            </div>
          ) : (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 4,
                maxHeight: 110,
                overflowY: "auto",
              }}
            >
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
                          void handleLaunchLiveMatch({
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

          {(bridgeLog.length > 0 || telemetry.lastError || lastScreenshotPreview) && (
            <div
              style={{
                marginTop: 6,
                fontSize: 10,
                opacity: 0.75,
                display: "flex",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              {bridgeLog.length > 0 && <span>Latest Bridge Event: {bridgeLog[0]}</span>}
              {telemetry.lastError && (
                <span data-testid="webgl-telemetry-last-error" style={{ color: "#ff8a8a" }}>
                  Bridge Error: {telemetry.lastError}
                </span>
              )}
              {lastScreenshotPreview && (
                <span data-testid="webgl-screenshot-captured-indicator" style={{ color: "#a8f0c6" }}>
                  PNG Captured
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

export default UnityAuthoringEmbed;
