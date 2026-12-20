import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
} from "react";
import {contentAddressedArtHash} from "../../lib/assigned-card-art";
import type { AuthoringCardDesc, CardsMap, InlineSpriteSheetSpec } from "../../lib/authoring-types";
import { graphqlHost } from "../../lib/config";
import { resolveLegacyBuild, type UnityBuild } from "../../lib/webgl-build";
import { trackSpellsourceEvent } from "../GoogleAnalytics";
import {
  UnityBridgeController,
  getSharedUnityBridgeController,
  inspectUnityGameState,
  inspectUnitySessionAuth,
  normalizeUnityBridgeCommand,
  type NormalizedUnityBridgeCommand,
  type SpellsourceUnityInstance,
  type UnityAuthoringMode,
  type UnityBridgeTelemetry,
  type UnityInternalGameState,
  type UnitySessionAuthSnapshot,
  type UnitySessionConfiguration,
  type UnityStageMirrorState,
} from "../authoring/UnityBridgeController";

declare global {
  interface Window {
    createUnityInstance?: (
      canvas: HTMLCanvasElement,
      config: Record<string, unknown>,
      onProgress?: (progress: number) => void
    ) => Promise<{ Quit: () => Promise<void> }>;
  }
}

export interface SpellsourceWebGLCanvasHandle {
  getCanvas: () => HTMLCanvasElement | null;
  dispatchCommand: (payload: Record<string, unknown>) => boolean;
  dispatchBatch: (payloads: Record<string, unknown>[]) => boolean[];
  captureScreenshotDataUrl: () => string;
  getTelemetry: () => UnityBridgeTelemetry;
  getQueuedCommands: () => NormalizedUnityBridgeCommand[];
  getStageState: () => UnityStageMirrorState;
  inspectUnityGameState: () => UnityInternalGameState | null;
  inspectUnitySessionAuth: () => UnitySessionAuthSnapshot | null;
}

export interface SpellsourceWebGLCanvasProps {
  layout?: "fullscreen" | "embedded";
  canvasId?: string;
  width?: number;
  height?: number;
  buildId?: string;
  controller?: UnityBridgeController;
  manageControllerWindowLifecycle?: boolean;
  sessionConfig?: UnitySessionConfiguration;
  initialMode?: UnityAuthoringMode;
  initialCommands?: Record<string, unknown>[];
  showDefaultLoadingOverlay?: boolean;
  showSessionRecoveryOverlay?: boolean;
  onResumeMatch?: () => void;
  unavailableErrorMessage?: string;
  containerStyle?: CSSProperties;
  canvasStyle?: CSSProperties;
  canvasRefOut?: MutableRefObject<HTMLCanvasElement | null>;
  paintFallback2dCanvas?: (
    canvas: HTMLCanvasElement | null,
    stage: UnityStageMirrorState,
    telemetry: UnityBridgeTelemetry
  ) => void;
  onProgress?: (progress: number, status: string) => void;
  onReady?: (build: UnityBuild, instance: SpellsourceUnityInstance) => void;
  onError?: (errorMessage: string) => void;
  onTelemetryChange?: (
    telemetry: UnityBridgeTelemetry,
    stage: UnityStageMirrorState
  ) => void;
  children?: ReactNode;
}

export const FALLBACK_1X1_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

async function resolveSpellsourceUnityBuild(
  explicitBuildId?: string,
  unavailableMessage?: string
): Promise<UnityBuild> {
  const legacy = process.env.NEXT_PUBLIC_SPELLSOURCE_WEBGL_INDEX;
  if (legacy) return resolveLegacyBuild(legacy);
  const queryBuildId =
    explicitBuildId ??
    (typeof location !== "undefined"
      ? new URLSearchParams(location.search).get("buildId") ?? undefined
      : undefined) ??
    process.env.NEXT_PUBLIC_SPELLSOURCE_WEBGL_BUILD_ID;
  const url = `/api/webgl/build${queryBuildId ? `?buildId=${encodeURIComponent(queryBuildId)}` : ""}`;
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(
      unavailableMessage ?? "The browser build is temporarily unavailable. Please retry."
    );
  }
  return response.json();
}

function loadUnityLoaderScriptOnce(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof window !== "undefined" && window.createUnityInstance) {
      resolve();
      return;
    }
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error(`Failed to load Unity loader ${src}`)),
        { once: true }
      );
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
 * Canonical, single configurable Unity 6 WebGL canvas component for Spellsource.
 * Used directly in fullscreen mode by `/game` and wrapped by `<CardAuthoring />`,
 * `<BattlefieldAuthoring />`, `<VfxAuthoring />`, and `<UnityAuthoringEmbed />`.
 */
export const SpellsourceWebGLCanvas = forwardRef<
  SpellsourceWebGLCanvasHandle,
  SpellsourceWebGLCanvasProps
>(function SpellsourceWebGLCanvasInner(
  {
    layout = "embedded",
    canvasId,
    width,
    height,
    buildId,
    controller: externalController,
    manageControllerWindowLifecycle = true,
    sessionConfig,
    initialMode = "card_preview",
    initialCommands,
    showDefaultLoadingOverlay,
    showSessionRecoveryOverlay,
    onResumeMatch,
    unavailableErrorMessage,
    containerStyle,
    canvasStyle,
    canvasRefOut,
    paintFallback2dCanvas,
    onProgress,
    onReady,
    onError,
    onTelemetryChange,
    children,
  },
  ref
) {
  const isFullscreen = layout === "fullscreen";
  const resolvedShowLoading = showDefaultLoadingOverlay ?? isFullscreen;
  const resolvedShowRecovery = showSessionRecoveryOverlay ?? isFullscreen;

  const bridge = useMemo(
    () => externalController ?? getSharedUnityBridgeController(),
    [externalController]
  );

  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onProgressRef = useRef(onProgress);
  const onReadyRef = useRef(onReady);
  const onErrorRef = useRef(onError);
  const onTelemetryChangeRef = useRef(onTelemetryChange);
  onProgressRef.current = onProgress;
  onReadyRef.current = onReady;
  onErrorRef.current = onError;
  onTelemetryChangeRef.current = onTelemetryChange;

  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("Finding the latest build");
  const [version, setVersion] = useState<string>();
  const [error, setError] = useState<string>();
  const [ready, setReady] = useState(false);
  const [sessionStatus, setSessionStatus] = useState<string>();
  const [canReconnect, setCanReconnect] = useState(false);
  const recoveryReason = useRef<string | undefined>(undefined);
  const resumeRequested = useRef(false);
  const resumeMatchRef = useRef(onResumeMatch);
  resumeMatchRef.current = onResumeMatch;
  useEffect(() => {
    if (!canReconnect || !resumeMatchRef.current) return;
    const resumeWhenOnline = () => {
      if (resumeRequested.current || !navigator.onLine || document.hidden) return;
      resumeRequested.current = true;
      resumeMatchRef.current?.();
    };
    const timer = window.setTimeout(resumeWhenOnline, 3000);
    window.addEventListener("online", resumeWhenOnline);
    document.addEventListener("visibilitychange", resumeWhenOnline);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", resumeWhenOnline);
      document.removeEventListener("visibilitychange", resumeWhenOnline);
    };
  }, [canReconnect]);

  const setCanvasElement = useCallback(
    (node: HTMLCanvasElement | null) => {
      (canvasRef as MutableRefObject<HTMLCanvasElement | null>).current = node;
      if (canvasRefOut) {
        canvasRefOut.current = node;
      }
    },
    [canvasRefOut]
  );

  const captureScreenshotDataUrl = useCallback((): string => {
    const canvas = canvasRef.current;
    paintFallback2dCanvas?.(canvas, bridge.getStageState(), bridge.getTelemetry());
    if (canvas && typeof canvas.toDataURL === "function") {
      try {
        const dataUrl = canvas.toDataURL("image/png");
        if (typeof dataUrl === "string" && dataUrl.startsWith("data:image/")) {
          return dataUrl;
        }
      } catch {
        // Fallback when canvas context restricts readback
      }
    }
    return FALLBACK_1X1_PNG_DATA_URL;
  }, [bridge, paintFallback2dCanvas]);

  useImperativeHandle(
    ref,
    () => ({
      getCanvas: () => canvasRef.current,
      dispatchCommand: (payload: Record<string, unknown>) =>
        bridge.dispatchCommand(normalizeUnityBridgeCommand(payload)),
      dispatchBatch: (payloads: Record<string, unknown>[]) =>
        payloads.map((cmd) => bridge.dispatchCommand(normalizeUnityBridgeCommand(cmd))),
      captureScreenshotDataUrl,
      getTelemetry: () => bridge.getTelemetry(),
      getQueuedCommands: () => bridge.getQueuedCommands(),
      getStageState: () => bridge.getStageState(),
      inspectUnityGameState: () => bridge.inspectUnityGameState(),
      inspectUnitySessionAuth: () => bridge.inspectUnitySessionAuth(),
    }),
    [bridge, captureScreenshotDataUrl]
  );

  useEffect(() => {
    if (!manageControllerWindowLifecycle) return;
    bridge.beginBootLifecycle();
    const detach = bridge.attachToWindow();
    const unsubscribe = bridge.subscribe((nextTelemetry, nextStage) => {
      onTelemetryChangeRef.current?.(nextTelemetry, nextStage);
    });
    return () => {
      unsubscribe();
      detach();
      bridge.endBootLifecycle();
    };
  }, [bridge, manageControllerWindowLifecycle]);

  useEffect(() => {
    if (!sessionConfig) return;
    bridge.setSessionConfig(sessionConfig);
  }, [bridge, sessionConfig]);

  useEffect(() => {
    if (!initialMode || isFullscreen) return;
    if (!externalController && bridge.getQueuedCommands().length === 0 && !bridge.getTelemetry().ready) {
      bridge.dispatchCommand({ action: "set_authoring_mode", mode: initialMode });
    }
  }, [bridge, externalController, initialMode, isFullscreen]);

  useEffect(() => {
    if (!initialCommands || initialCommands.length === 0) return;
    for (const cmd of initialCommands) {
      bridge.dispatchCommand(normalizeUnityBridgeCommand(cmd));
    }
  }, [bridge, initialCommands]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let instance: SpellsourceUnityInstance | undefined;

    const fitFullscreen = () => {
      if (!isFullscreen) return;
      const frame = frameRef.current;
      const rect = frame?.getBoundingClientRect();
      const style = frame ? getComputedStyle(frame) : undefined;
      const horizontal = style ? (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) : 0;
      const vertical = style ? (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0) : 0;
      // Measure the fixed fullscreen container rather than visualViewport.height so
      // Mobile Safari's soft keyboard overlays in place without squashing the canvas.
      const baseWidth = rect && rect.width > 0 ? rect.width : (window.visualViewport?.width ?? window.innerWidth);
      const baseHeight = rect && rect.height > 0 ? rect.height : window.innerHeight;
      canvas.style.width = `${Math.max(1, baseWidth - horizontal)}px`;
      canvas.style.height = `${Math.max(1, baseHeight - vertical)}px`;
    };

    const onSession = (event: Event) => {
      const state = (event as CustomEvent<{ phase: string; message?: string; canvas?: HTMLCanvasElement }>).detail;
      if (!state || (state.canvas && state.canvas !== canvas)) return;
      const settled = ["live", "idle", "ended", "authenticationRequired"].includes(state.phase);
      if (settled) {
        recoveryReason.current = undefined;
        resumeRequested.current = false;
      } else if (state.phase === "reconnecting") {
        recoveryReason.current = state.message ?? recoveryReason.current ?? "Reconnecting…";
      }
      setCanReconnect(state.phase === "reconnecting");
      setSessionStatus(recoveryReason.current);
      document.documentElement.dataset.gameSession = state.phase;
      if (state.phase === "live" || state.phase === "ended") {
        trackSpellsourceEvent("game_session_phase", { phase: state.phase });
      }
    };

    const onContextLost = (event: Event) => {
      event.preventDefault();
      const msg = "The graphics context was interrupted. Reload to restore your session.";
      setError(msg);
      bridge.setBootError(msg);
      onErrorRef.current?.(msg);
    };

    window.addEventListener("spellsource-session", onSession);
    canvas.addEventListener("webglcontextlost", onContextLost);
    if (isFullscreen) {
      delete document.documentElement.dataset.unityWebInputHost;
      window.visualViewport?.addEventListener("resize", fitFullscreen);
      window.addEventListener("resize", fitFullscreen);
      fitFullscreen();
    } else {
      document.documentElement.dataset.unityWebInputHost = "embedded";
    }

    (async () => {
      const build = await resolveSpellsourceUnityBuild(buildId, unavailableErrorMessage);
      if (cancelled) return;
      setVersion(build.productVersion);
      if (isFullscreen) {
        document.documentElement.dataset.webglBuild = build.buildId ?? "legacy";
        document.documentElement.dataset.webglRevision = build.sourceRevision ?? "";
      }
      setStatus("Downloading");
      onProgressRef.current?.(0, "Downloading");
      await loadUnityLoaderScriptOnce(build.loaderUrl);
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
          if (cancelled) return;
          const nextStatus = p < 0.9 ? "Downloading" : "Starting";
          setProgress(p);
          setStatus(nextStatus);
          onProgressRef.current?.(p, nextStatus);
        }
      );

      if (cancelled) {
        await rawInstance.Quit();
        return;
      }

      instance = rawInstance as SpellsourceUnityInstance;
      window.__spellsourceUnityInstance = instance;
      window.__spellsourceInspectUnityGameState = () => inspectUnityGameState(window);
      window.__spellsourceInspectUnitySessionAuth = () => inspectUnitySessionAuth(window);
      bridge.attachUnityInstance(instance);
      setReady(true);
      onReadyRef.current?.(build, instance);
    })().catch((e: unknown) => {
      if (!cancelled) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        bridge.setBootError(msg);
        onErrorRef.current?.(msg);
      }
    });

    return () => {
      cancelled = true;
      if (window.__spellsourceUnityInstance === instance || !isFullscreen) {
        window.__spellsourceUnityInstance = undefined;
      }
      bridge.attachUnityInstance(null);
      if (isFullscreen) {
        window.removeEventListener("resize", fitFullscreen);
        window.visualViewport?.removeEventListener("resize", fitFullscreen);
      }
      window.removeEventListener("spellsource-session", onSession);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      instance?.Quit?.().catch(() => undefined);
    };
  }, [bridge, buildId, isFullscreen, unavailableErrorMessage]);

  const resolvedCanvasId =
    canvasId ?? (isFullscreen ? "unity-canvas" : "spellsource-authoring-unity-canvas");
  const resolvedWidth = width ?? (isFullscreen ? 1280 : 960);
  const resolvedHeight = height ?? (isFullscreen ? 720 : 540);

  return (
    <div
      ref={frameRef}
      data-testid={isFullscreen ? "spellsource-webgl-fullscreen-root" : "spellsource-webgl-embedded-root"}
      style={
        isFullscreen
          ? {
              position: "fixed",
              inset: 0,
              background: "#000",
              padding:
                "env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)",
              ...containerStyle,
            }
          : {
              position: "relative",
              width: "100%",
              height: "100%",
              minHeight: 340,
              background: "#0b0d17",
              borderRadius: 8,
              border: "1px solid #2b3052",
              overflow: "hidden",
              ...containerStyle,
            }
      }
    >
      <canvas
        ref={setCanvasElement}
        id={resolvedCanvasId}
        width={resolvedWidth}
        height={resolvedHeight}
        tabIndex={-1}
        style={
          isFullscreen
            ? {
                position: "absolute",
                top: "env(safe-area-inset-top)",
                left: "env(safe-area-inset-left)",
                imageRendering: "pixelated",
                touchAction: "none",
                ...canvasStyle,
              }
            : {
                width: "100%",
                height: "100%",
                display: "block",
                imageRendering: "pixelated",
                ...canvasStyle,
              }
        }
      />

      {children}

      {resolvedShowLoading && (!ready || error) && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 24,
            background: "linear-gradient(180deg, #1d1e5b 0%, #341f42 100%)",
            color: "#fff",
            fontFamily: "sans-serif",
            textAlign: "center",
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/static/assets/spellsource.png"
            alt="Spellsource"
            style={{ width: "min(70vw, 480px)" }}
          />
          {error ? (
            <div style={{ maxWidth: 480, padding: "0 24px" }}>
              <p>Spellsource could not continue.</p>
              <p style={{ opacity: 0.7, fontSize: 14 }}>{error}</p>
              <button onClick={() => location.reload()}>Reload and restore session</button>
            </div>
          ) : (
            <>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress * 100)}
                style={{
                  width: "min(60vw, 400px)",
                  height: 12,
                  border: "2px solid #fab982",
                  borderRadius: 6,
                  overflow: "hidden",
                  background: "rgba(0,0,0,0.4)",
                }}
              >
                <div
                  style={{
                    width: `${Math.round(progress * 100)}%`,
                    height: "100%",
                    background: "#fab982",
                    transition: "width 200ms linear",
                  }}
                />
              </div>
              <div style={{ fontSize: 14, opacity: 0.85 }}>
                {status}
                {status === "Downloading" ? ` ${Math.round(progress * 100)}%` : ""}
                {version ? ` · v${version}` : ""}
              </div>
            </>
          )}
        </div>
      )}

      {resolvedShowRecovery && ready && !error && sessionStatus && (
        <div
          role="status"
          aria-live="polite"
          data-testid="game-recovery"
          style={{
            position: "absolute",
            inset: 0,
            background: "#211d32",
            color: "white",
            display: "grid",
            placeItems: "center",
            padding: "max(24px, env(safe-area-inset-top))",
            touchAction: "none",
          }}
        >
          <div style={{ textAlign: "center" }}>
            <p>{sessionStatus}</p>
            {canReconnect && onResumeMatch && <button type="button" onClick={() => {
              if (!resumeRequested.current) {
                resumeRequested.current = true;
                onResumeMatch();
              }
            }}>Reconnect to match</button>}
          </div>
        </div>
      )}
    </div>
  );
});

export interface CardAuthoringProps {
  cardId: string;
  cardDesc: AuthoringCardDesc;
  base64ArtPng?: string;
  spriteSheetSpec?: InlineSpriteSheetSpec;
  accessToken?: string;
  controller?: UnityBridgeController;
  height?: number;
}

/**
 * Simple, non-configured card-preview wrapper around `<SpellsourceWebGLCanvas />`.
 */
export const CardAuthoring = forwardRef<SpellsourceWebGLCanvasHandle, CardAuthoringProps>(
  function CardAuthoringInner(
    { cardId, cardDesc, base64ArtPng, spriteSheetSpec, accessToken, controller, height = 420 },
    ref
  ) {
    const bridge = useMemo(() => controller ?? new UnityBridgeController("card_preview"), [controller]);
    const sessionConfig = useMemo<UnitySessionConfiguration>(() => {
      const gqlUrl = `${graphqlHost.replace(/\/+$/, "")}/graphql`;
      return {
        graphqlUrl: gqlUrl,
        wsUrl: gqlUrl.replace(/^http/, "ws").replace(/\/graphql$/, "/subscriptions"),
        accessToken: accessToken ?? "",
        hideMenuNavigation: true,
      };
    }, [accessToken]);

    useEffect(() => {
      bridge.dispatchBatch([
        {
          action: "upsert_draft_cards",
          selectedCardId: cardId,
          cards: [
            {
              cardId,
              cardDescJson: JSON.stringify(cardDesc),
              ...(base64ArtPng ? { base64ArtPng } : {}),
              ...(spriteSheetSpec ? { spriteSheetSpec } : {}),
            },
          ],
        },
        {
          action: "set_authoring_mode",
          mode: "card_preview",
          selectedCardId: cardId,
        },
      ]);
    }, [base64ArtPng, bridge, cardDesc, cardId, spriteSheetSpec]);

    return (
      <SpellsourceWebGLCanvas
        ref={ref}
        layout="embedded"
        controller={bridge}
        sessionConfig={sessionConfig}
        initialMode="card_preview"
        containerStyle={{ minHeight: height }}
      />
    );
  }
);

export interface BattlefieldAuthoringProps {
  recordedCast?: {
    sourceId: number;
    targetId?: number;
    multiTarget?: boolean;
    untargeted?: boolean;
    statusKind?: string;
    stacks?: number;
  };
  previewPointerMode?: UnitySessionConfiguration["pointerMode"];
  matchId?: string;
  resumeAttempt?: number;
  onResumeMatch?: () => void;
  live?: boolean;
  liveCards?: CardsMap;
  reviewSprites?: import("../authoring/ArtReview").ReviewSprites;
  cardsMap?: CardsMap;
  serverGameMessage?: Record<string, unknown>;
  playerKey?: string;
  playerSecret?: string;
  accessToken?: string;
  controller?: UnityBridgeController;
  height?: number;
}

/**
 * Simple, non-configured board/match wrapper around `<SpellsourceWebGLCanvas />`.
 */
function snapshotHandMounted(bridge: UnityBridgeController, expectedCount: number) {
  if (!expectedCount) return true;
  const hand = (window as Window & {__spellsourceHandLayout?: {count: number; right: number; width: number}}).__spellsourceHandLayout;
  if (hand?.count === expectedCount && hand.right > hand.width / 2) return true;
  // The tucked touch hand has hit regions even when it has no desktop layout report.
  bridge.dispatchCommand({action: "get_ui_targets"});
  const raw = window.__lastUnityWebComponentBridgeEvent;
  let result;
  try {
    result = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return false;
  }
  if (!Array.isArray(result?.uiTargets)) return false;
  const cards = result.uiTargets.filter((target: {parentName: string; fx: number; fy: number}) =>
    target.parentName.endsWith("/Hand") && target.fx > 0 && target.fx < 1 && target.fy > 0 && target.fy < 1);
  return cards.length === expectedCount;
}

export const BattlefieldAuthoring = forwardRef<
  SpellsourceWebGLCanvasHandle,
  BattlefieldAuthoringProps
>(function BattlefieldAuthoringInner(
  { live, recordedCast, liveCards, reviewSprites, cardsMap, serverGameMessage, playerKey, playerSecret, accessToken, controller, height, onResumeMatch, resumeAttempt = 0, matchId, previewPointerMode },
  ref
) {
  const isLive = live ?? Boolean(playerKey);
  const bridge = useMemo(
    () => controller ?? new UnityBridgeController(isLive ? "live_match" : "board_preview"),
    [controller, isLive]
  );
  const [instance, setInstance] = useState<SpellsourceUnityInstance>();
  const [connectionError, setConnectionError] = useState("");
  const [connectAttempt, setConnectAttempt] = useState(0);
  const receiptRecovery = Boolean(onResumeMatch);
  const [displayedMatch, setDisplayedMatch] = useState<string>();
  const firstMatch = useRef(matchId);
  const playerCanvas = useRef<HTMLCanvasElement>(null);
  const sessionConfig = useMemo<UnitySessionConfiguration>(() => {
    const gqlUrl = `${graphqlHost.replace(/\/+$/, "")}/graphql`;
    return {
      graphqlUrl: gqlUrl,
      wsUrl: gqlUrl.replace(/^http/, "ws").replace(/\/graphql$/, "/subscriptions"),
      accessToken: accessToken ?? "",
      hideMenuNavigation: !isLive && !serverGameMessage,
      embeddedMatch: isLive || Boolean(serverGameMessage),
      receiptRecovery,
      ...(!isLive && previewPointerMode ? {pointerMode: previewPointerMode} : {}),
    };
  }, [accessToken, isLive, receiptRecovery, Boolean(serverGameMessage), previewPointerMode]);

  // The seat stays connected while the designer edits. Send only visuals
  // after login, never a replacement card definition or a simulated game state.
  const primed = useMemo(() => new Set<string>(), [instance, matchId, resumeAttempt]);
  const [readySeat, setReadySeat] = useState<string>();
  useEffect(() => {
    if (!instance || !isLive || !matchId || readySeat !== matchId || !liveCards) return;
    // A hash with no cardDesc primes Unity's in-memory PNG cache only. Never send a
    // private upload URL or change a card definition to preview an illustration.
    const previews = new Map(reviewSprites?.map(item=>[item.cardKey,item]));
    for (const {hash,base64ArtPng} of previews.values()) {
      if (!base64ArtPng || primed.has(hash)) continue;
      instance.SendMessage?.("UnityWebComponentBridge", "ExecuteBridgeCommandJson",
        JSON.stringify({action:"upsert_draft_cards", cards:[{cardId:hash, base64ArtPng}]}));
      primed.add(hash);
    }
    const cards = Object.entries(liveCards).flatMap(([key, {cardDesc, artHash}]) => {
      const cardId = cardDesc.id || key;
      if (!cardId || cardId === "hidden") return [];
      const named = cardDesc.art?.sprite?.named;
      const hash = previews.get(key)?.hash ?? contentAddressedArtHash(named ?? artHash);
      const spriteNamed = hash ? "/art/" + hash + ".png" : named || null;
      if (spriteNamed && !hash && /[:/\\]/.test(spriteNamed)) return [];
      return [{cardId, spriteNamed, particleHierarchyJson: cardDesc.art?.particleHierarchyJson || null}];
    });
    if (cards.length) instance.SendMessage?.("UnityWebComponentBridge", "ExecuteBridgeCommandJson",
      JSON.stringify({action:"update_match_art", sessionId:matchId, cards}));
  }, [instance, isLive, liveCards, reviewSprites, primed, matchId, readySeat]);

  // Unity signals bridge availability before its GraphQL client has finished
  // restoring the previous account. Wait for this seat's login before connecting.
  useEffect(() => {
    if (!isLive || !accessToken || !instance) return;
    setConnectionError("");
    setReadySeat(undefined);
    let lastLogin = 0;
    let lastConnect = 0;
    let synchronized = false;
    const watchSeat = (event: Event) => {
      const detail = (event as CustomEvent<{canvas?: HTMLCanvasElement; phase?: string}>).detail;
      if (!lastConnect || detail?.canvas !== playerCanvas.current) return;
      if (detail.phase === "synchronizing") synchronized = true;
      if (synchronized && detail.phase === "live") setDisplayedMatch(matchId);
    };
    window.addEventListener("spellsource-session", watchSeat);
    const deadline = Date.now() + 60_000;
    const send = (command: Record<string, unknown>) =>
      instance.SendMessage?.("UnityWebComponentBridge", "ExecuteBridgeCommandJson", JSON.stringify(command));
    const timer = window.setInterval(() => {
      if (Date.now() >= deadline) {
        window.clearInterval(timer);
        setConnectionError("The game did not connect. Reconnect to this match to try again.");
        return;
      }
      const state = bridge.inspectUnityGameState();
      if (!state?.ok) return;
      const seat = bridge.inspectUnitySessionAuth();
      if (!state.authenticated || seat?.token !== accessToken || !state.isClientReady) {
        if (Date.now() - lastLogin >= 5000) {
          lastLogin = Date.now();
          send({
            action: "configure_session",
            ...(state.graphqlUrl === sessionConfig.graphqlUrl ? {} : {
              graphqlUrl: sessionConfig.graphqlUrl, wsUrl: sessionConfig.wsUrl,
            }),
            accessToken, hideMenuNavigation: false, embeddedMatch: true, receiptRecovery,
          });
        }
        return;
      }
      if (lastConnect && state.sessionPhase === "Live" && state.totalEntityCount > 0) {
        setReadySeat(matchId);
        window.clearInterval(timer);
      } else if (Date.now() - lastConnect >= 8000) {
        // A cached, matching Unity login bypasses the authentication branch above.
        if (!lastLogin && !lastConnect) {
          send({ action: "configure_session", embeddedMatch: true, receiptRecovery, hideMenuNavigation: false });
        }
        synchronized = state.sessionPhase === "Synchronizing";
        lastConnect = Date.now();
        send({ action: "connect_authoring_match", sessionId: matchId, playerKey, playerSecret, hideMenuNavigation: false });
      }
    }, 500);
    return () => { window.clearInterval(timer); window.removeEventListener("spellsource-session", watchSeat); };
  }, [accessToken, bridge, matchId, connectAttempt, resumeAttempt, instance, isLive, playerKey, playerSecret, sessionConfig]);

  useEffect(() => {
    if (cardsMap && Object.keys(cardsMap).length > 0) {
      bridge.dispatchCommand({
        action: "upsert_draft_cards",
        cards: Object.entries(cardsMap).map(([key, entry]) => ({
          cardId: entry.cardDesc.id || key,
          cardDescJson: JSON.stringify(entry.cardDesc),
        })),
      });
    }
    if (isLive && accessToken) return;
    if (isLive) {
      bridge.dispatchCommand({
        action: "connect_authoring_match",
        playerKey,
        playerSecret: playerSecret ?? "",
      });
    } else if (serverGameMessage) {
      bridge.dispatchCommand({
        action: "load_visual_snapshot",
        serverGameMessage,
      });
    } else {
      bridge.dispatchCommand({
        action: "set_authoring_mode",
        mode: "board_preview",
      });
    }
  }, [accessToken, bridge, cardsMap, isLive, playerKey, playerSecret, serverGameMessage]);

  useEffect(() => {
    if (isLive || !instance || !serverGameMessage) return;
    // The native game hydrates a visual snapshot before its route change registers the local hand
    // zone. Replay the frozen message once on the active battlefield, after its first layout.
    const battlefieldRoute = 12; // GameUIRoutes.battlefield
    let lastRefresh = 0;
    let stableSince = 0;
    let attempts = 0;
    const deadline = Date.now() + 30000;
    const timer = window.setInterval(() => {
      const state = bridge.inspectUnityGameState();
      if (Date.now() > deadline) { window.clearInterval(timer); return; }
      if (!state?.hasGameController) return;
      if (!bridge.getTelemetry().ready) {
        // Shipped game clients answer state queries before login and may omit the editor ready event.
        bridge.attachUnityInstance(instance, {markReadyImmediately: true});
      }
      if (state.currentRoute !== battlefieldRoute) return;
      if (snapshotHandMounted(bridge, state.localPlayer.handCount)) {
        stableSince ||= Date.now();
        if (Date.now() - stableSince > 2200) {
          window.clearInterval(timer);
          if (recordedCast) bridge.dispatchCommand({action: "play_recorded_cast", ...recordedCast});
        }
        return;
      }
      stableSince = 0;
      if (!state.localPlayer.handCount || attempts === 3) {
        window.clearInterval(timer);
        return;
      }
      if (Date.now() - lastRefresh < 1500) return;
      lastRefresh = Date.now();
      attempts++;
      bridge.dispatchCommand({action: "load_visual_snapshot", serverGameMessage});
    }, 250);
    return () => window.clearInterval(timer);
  }, [bridge, instance, isLive, serverGameMessage, recordedCast]);

  return (
    <div style={{position:"relative"}}>
    <SpellsourceWebGLCanvas
      ref={ref}
      canvasRefOut={playerCanvas}
      layout="embedded"
      controller={bridge}
      sessionConfig={isLive && accessToken ? undefined : sessionConfig}
      onReady={(_, unity) => setInstance(unity)}
      initialMode={isLive ? "live_match" : "board_preview"}
      showDefaultLoadingOverlay
      showSessionRecoveryOverlay
      onResumeMatch={onResumeMatch}
      containerStyle={{ height: height ?? "auto", minHeight: 0, aspectRatio: height ? undefined : "var(--battlefield-aspect, 16 / 9)" }}
      canvasStyle={{ position: "absolute", inset: 0 }}
    />
    {matchId && (displayedMatch ?? firstMatch.current) !== matchId && !connectionError &&
      <div role="status" data-testid="switching-match" style={{position:"absolute",inset:0,display:"grid",placeItems:"center",background:"#211d32",color:"white"}}>
        Connecting to match…
      </div>}
    {connectionError && <p role="alert">{connectionError} <button onClick={onResumeMatch ?? (() => setConnectAttempt(n => n + 1))}>Reconnect</button></p>}
    </div>
  );
});

export interface VfxAuthoringProps {
  hierarchyJson: string;
  playbackAction?: "play" | "pause" | "stop" | "simulate";
  simulationTime?: number;
  controller?: UnityBridgeController;
  height?: number;
}

/**
 * Simple, non-configured spell-particle VFX wrapper around `<SpellsourceWebGLCanvas />`.
 */
export const VfxAuthoring = forwardRef<SpellsourceWebGLCanvasHandle, VfxAuthoringProps>(
  function VfxAuthoringInner(
    { hierarchyJson, playbackAction = "simulate", simulationTime = 0.6, controller, height = 420 },
    ref
  ) {
    const bridge = useMemo(() => controller ?? new UnityBridgeController("vfx_preview"), [controller]);
    const [instance, setInstance] = useState<SpellsourceUnityInstance>();
    useEffect(() => {
      if (!instance || bridge.getTelemetry().ready) return;
      const timer = window.setInterval(() => {
        if (!bridge.inspectUnityGameState()?.hasGameController) return;
        bridge.attachUnityInstance(instance, {markReadyImmediately: true});
        window.clearInterval(timer);
      }, 250);
      return () => window.clearInterval(timer);
    }, [bridge, instance]);

    useEffect(() => {
      bridge.dispatchBatch([
        {
          action: "set_authoring_mode",
          mode: "vfx_preview",
          hierarchyJson,
        },
        {
          action: "control_particles",
          playbackAction,
          simulationTime,
        },
      ]);
    }, [bridge, hierarchyJson, playbackAction, simulationTime]);

    return (
      <SpellsourceWebGLCanvas
        ref={ref}
        layout="embedded"
        controller={bridge}
        initialMode="vfx_preview"
        onReady={(_, unity) => setInstance(unity)}
        containerStyle={{ height, minHeight: 0 }}
      />
    );
  }
);

export default SpellsourceWebGLCanvas;
