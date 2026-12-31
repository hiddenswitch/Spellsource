import {readBuildDescriptor} from "../../lib/webgl-build-request";
import {notifyWorkshopViewportWheel} from "../../lib/authoring-chat-scroll";
import {reportClientFailure, unityFailureHandler, unityDiagnostics} from "../../lib/workshop-client-error";
import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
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

const recoveryButtonStyle = {
  padding: "6px 12px", border: "2px solid #201b40", background: "#fab982",
  color: "#201b40", font: "bold 15px/20px sans-serif", boxShadow: "0 3px 0 #a25373",
};

export interface UnityBrowserPerfState {
  mode: "unmounted" | "embedded" | "fullscreen";
  isIntersecting: boolean;
  isPageVisible: boolean;
  targetFps: number;
  renderedFrames: number;
  throttledFrames: number;
  suppressedKeyEvents: number;
  suppressedPointerEvents: number;
}

declare global {
  interface Window {
    createUnityInstance?: (
      canvas: HTMLCanvasElement,
      config: Record<string, unknown>,
      onProgress?: (progress: number) => void
    ) => Promise<{ Quit: () => Promise<void> }>;
    __spellsourceUnityPerfState?: UnityBrowserPerfState;
  }
}

export function isEditableDomTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  if (target.hasAttribute("data-unity-native-input")) {
    return false;
  }
  const tag = target.tagName.toUpperCase();
  if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") {
    return true;
  }
  if ((target as HTMLElement).isContentEditable) {
    return true;
  }
  const closest = target.closest(
    "[data-workshop-composer], textarea, input:not([data-unity-native-input]), select, [contenteditable='true']"
  );
  return Boolean(closest && !closest.hasAttribute("data-unity-native-input"));
}

interface ActiveUnityHostRuntimeState {
  liveMatch: boolean;
  motionPreview: boolean;
  mounted: boolean;
  isEmbedded: boolean;
  canvas: HTMLCanvasElement | null;
  isIntersecting: boolean;
  isPageVisible: boolean;
  activeUntilMs: number;
  bootDepth: number;
  lastFrameAtMs: number;
  renderedFrames: number;
  throttledFrames: number;
  suppressedKeyEvents: number;
  suppressedPointerEvents: number;
}

const unityRuntimeGuardState: ActiveUnityHostRuntimeState = {
  liveMatch: false,
  motionPreview: false,
  mounted: false,
  isEmbedded: false,
  canvas: null,
  isIntersecting: true,
  isPageVisible: true,
  activeUntilMs: 0,
  bootDepth: 0,
  lastFrameAtMs: 0,
  renderedFrames: 0,
  throttledFrames: 0,
  suppressedKeyEvents: 0,
  suppressedPointerEvents: 0,
};

function syncPerfStateOnWindow(): void {
  if (typeof window === "undefined") return;
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  let targetFps = 60;
  if (!unityRuntimeGuardState.mounted) {
    targetFps = 0;
  } else if (unityRuntimeGuardState.isEmbedded) {
    if (!unityRuntimeGuardState.isPageVisible || (!unityRuntimeGuardState.liveMatch && !unityRuntimeGuardState.isIntersecting)) {
      targetFps = 1;
    } else if (unityRuntimeGuardState.liveMatch || unityRuntimeGuardState.motionPreview) {
      targetFps = 60;
    } else if (now <= unityRuntimeGuardState.activeUntilMs) {
      targetFps = 30;
    } else {
      targetFps = 20;
    }
  }
  window.__spellsourceUnityPerfState = {
    mode: !unityRuntimeGuardState.mounted
      ? "unmounted"
      : unityRuntimeGuardState.isEmbedded
      ? "embedded"
      : "fullscreen",
    isIntersecting: unityRuntimeGuardState.isIntersecting,
    isPageVisible: unityRuntimeGuardState.isPageVisible,
    targetFps,
    renderedFrames: unityRuntimeGuardState.renderedFrames,
    throttledFrames: unityRuntimeGuardState.throttledFrames,
    suppressedKeyEvents: unityRuntimeGuardState.suppressedKeyEvents,
    suppressedPointerEvents: unityRuntimeGuardState.suppressedPointerEvents,
  };
}

function markEmbeddedUnityActivity(durationMs = 4000): void {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  unityRuntimeGuardState.activeUntilMs = Math.max(
    unityRuntimeGuardState.activeUntilMs,
    now + durationMs
  );
  syncPerfStateOnWindow();
}

let domAndRafGuardsInstalled = false;
const wrappedListenerMap = new WeakMap<
  EventListenerOrEventListenerObject,
  EventListenerOrEventListenerObject
>();

function isLikelyUnityEmscriptenListener(
  type: string,
  listener: EventListenerOrEventListenerObject
): boolean {
  if (
    type !== "keydown" &&
    type !== "keypress" &&
    type !== "keyup" &&
    type !== "mousedown" &&
    type !== "mouseup" &&
    type !== "wheel"
  ) {
    return false;
  }
  if (unityRuntimeGuardState.bootDepth > 0) return true;
  if (typeof listener === "function") {
    const src = Function.prototype.toString.call(listener);
    if (src.includes("JSEvents") || src.includes("keyEventHandlerFunc") || src.includes("dynCall")) {
      return true;
    }
  }
  return false;
}

// Emscripten cancels native zoom and scrolling even on empty areas of a canvas.
// Keep the original browser event (and its momentum) outside receptive Unity UI.
export function routeEmbeddedGestures(canvas: HTMLCanvasElement) {
  const state = window as Window & {__unityPointerOverScrollView?: boolean;
    __spellsourceHandLayout?: {top: number; height: number}};
  state.__unityPointerOverScrollView = false;
  const wheel = (event: WheelEvent) => {
    if (event.target === canvas && (event.ctrlKey || event.metaKey || !state.__unityPointerOverScrollView)) {
      notifyWorkshopViewportWheel(event);
      event.stopImmediatePropagation();
    }
  };
  // Let Unity see taps and drags, but only allow it to cancel native touch motion
  // when the gesture began in the card tray or on a scroll consumer.
  const original = canvas.addEventListener;
  let dragging = false;
  const touchStart = (event: TouchEvent) => {
    const hand = state.__spellsourceHandLayout;
    const box = canvas.getBoundingClientRect();
    dragging = event.touches.length === 1 && !!hand?.height &&
      event.touches[0].clientY >= box.bottom - box.height * hand.top / hand.height;
  };
  const move = (event: TouchEvent) => {
    if (event.touches.length === 1 && (dragging || state.__unityPointerOverScrollView) && event.cancelable)
      event.preventDefault();
  };
  canvas.addEventListener = function(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
    const opts = typeof options === "boolean" ? {capture: options} : options;
    original.call(canvas, type, listener, type === "touchstart" || type === "touchmove" ? {...opts, passive:true} : options);
  } as typeof canvas.addEventListener;
  window.addEventListener("wheel", wheel, {capture:true, passive:true});
  canvas.addEventListener("touchstart", touchStart, {capture:true});
  original.call(canvas, "touchmove", move as EventListener, {capture:true, passive:false});
  return () => {
    canvas.addEventListener = original;
    window.removeEventListener("wheel", wheel, true);
    canvas.removeEventListener("touchstart", touchStart, true);
    canvas.removeEventListener("touchmove", move, true);
    state.__unityPointerOverScrollView = false;
  };
}

export function ensureUnityBrowserGuardsInstalled(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (domAndRafGuardsInstalled) return;
  domAndRafGuardsInstalled = true;

  const patchEventTarget = (target: Window | Document) => {
    const origAdd = target.addEventListener.bind(target);
    const origRemove = target.removeEventListener.bind(target);

    target.addEventListener = function patchedAddEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions
    ): void {
      if (!listener || !isLikelyUnityEmscriptenListener(type, listener)) {
        origAdd(type, listener as EventListenerOrEventListenerObject, options);
        return;
      }
      let wrapped = wrappedListenerMap.get(listener);
      if (!wrapped) {
        const invokeOriginal = (evt: Event) => {
          if (typeof listener === "function") {
            listener.call(target, evt);
          } else if (typeof listener.handleEvent === "function") {
            listener.handleEvent(evt);
          }
        };
        wrapped = (evt: Event) => {
          if (type === "keydown" || type === "keypress" || type === "keyup") {
            const active = typeof document !== "undefined" ? document.activeElement : null;
            if (isEditableDomTarget(evt.target) || isEditableDomTarget(active)) {
              unityRuntimeGuardState.suppressedKeyEvents += 1;
              syncPerfStateOnWindow();
              return;
            }
            if (
              unityRuntimeGuardState.mounted &&
              unityRuntimeGuardState.isEmbedded &&
              unityRuntimeGuardState.canvas &&
              active !== unityRuntimeGuardState.canvas &&
              evt.target !== unityRuntimeGuardState.canvas
            ) {
              unityRuntimeGuardState.suppressedKeyEvents += 1;
              syncPerfStateOnWindow();
              return;
            }
          } else if (type === "mousedown" || type === "wheel") {
            if (
              unityRuntimeGuardState.mounted &&
              unityRuntimeGuardState.isEmbedded &&
              unityRuntimeGuardState.canvas &&
              evt.target instanceof Node &&
              !unityRuntimeGuardState.canvas.contains(evt.target)
            ) {
              unityRuntimeGuardState.suppressedPointerEvents += 1;
              syncPerfStateOnWindow();
              return;
            }
          }
          invokeOriginal(evt);
        };
        wrappedListenerMap.set(listener, wrapped);
      }
      origAdd(type, wrapped, options);
    } as typeof target.addEventListener;

    target.removeEventListener = function patchedRemoveEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions
    ): void {
      const actual = (listener && wrappedListenerMap.get(listener)) || listener;
      origRemove(type, actual as EventListenerOrEventListenerObject, options);
    } as typeof target.removeEventListener;
  };

  patchEventTarget(window);
  patchEventTarget(document);

  if (typeof window.requestAnimationFrame === "function") {
    const nativeRaf = window.requestAnimationFrame.bind(window);
    const nativeCancelRaf =
      typeof window.cancelAnimationFrame === "function"
        ? window.cancelAnimationFrame.bind(window)
        : (id: number) => window.clearTimeout(id);
    let nextSyntheticId = 900_000_000;
    const pendingTimers = new Map<
      number,
      { timeoutId?: ReturnType<typeof setTimeout>; rafId?: number; cancelled: boolean }
    >();

    window.requestAnimationFrame = function throttledUnityRequestAnimationFrame(
      callback: FrameRequestCallback
    ): number {
      if (!unityRuntimeGuardState.mounted || !unityRuntimeGuardState.isEmbedded) {
        return nativeRaf(callback);
      }
      const fnSource = Function.prototype.toString.call(callback);
      const isFpsProbe = fnSource.includes("rafUpdateLoop");
      const isUnityMainLoop =
        isFpsProbe ||
        fnSource.includes("MainLoop") ||
        fnSource.includes("currentlyRunningMainloop");
      if (!isUnityMainLoop) {
        return nativeRaf(callback);
      }

      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      let intervalMs = 33;
      if (!unityRuntimeGuardState.isPageVisible || (!unityRuntimeGuardState.liveMatch && !unityRuntimeGuardState.isIntersecting)) {
        intervalMs = isFpsProbe ? 2500 : 1000;
      } else if (isFpsProbe) {
        intervalMs = 500;
      } else if (unityRuntimeGuardState.liveMatch || unityRuntimeGuardState.motionPreview) {
        // The browser already schedules one animation frame per refresh. An
        // additional timer compounds Unity's own frame pacing.
        intervalMs = 0;
      } else if (now <= unityRuntimeGuardState.activeUntilMs) {
        intervalMs = 33; // ~30 FPS during interaction / command playback
      } else {
        intervalMs = 50; // ~20 FPS while visible and idle
      }

      const elapsed = now - unityRuntimeGuardState.lastFrameAtMs;
      const waitMs = isFpsProbe ? intervalMs : Math.max(0, intervalMs - elapsed);
      if (waitMs <= 4) {
        if (!isFpsProbe) {
          unityRuntimeGuardState.lastFrameAtMs = now;
          unityRuntimeGuardState.renderedFrames += 1;
          syncPerfStateOnWindow();
        }
        return nativeRaf(callback);
      }

      unityRuntimeGuardState.throttledFrames += 1;
      syncPerfStateOnWindow();
      const syntheticId = ++nextSyntheticId;
      const record: {
        timeoutId?: ReturnType<typeof setTimeout>;
        rafId?: number;
        cancelled: boolean;
      } = { cancelled: false };
      pendingTimers.set(syntheticId, record);
      record.timeoutId = setTimeout(() => {
        if (record.cancelled) {
          pendingTimers.delete(syntheticId);
          return;
        }
        record.rafId = nativeRaf((ts) => {
          pendingTimers.delete(syntheticId);
          if (record.cancelled) return;
          if (!isFpsProbe) {
            unityRuntimeGuardState.lastFrameAtMs = ts;
            unityRuntimeGuardState.renderedFrames += 1;
            syncPerfStateOnWindow();
          }
          callback(ts);
        });
      }, waitMs);
      return syntheticId;
    };

    window.cancelAnimationFrame = function throttledUnityCancelAnimationFrame(id: number): void {
      const record = pendingTimers.get(id);
      if (record) {
        record.cancelled = true;
        if (record.timeoutId !== undefined) clearTimeout(record.timeoutId);
        if (record.rafId !== undefined) nativeCancelRaf(record.rafId);
        pendingTimers.delete(id);
        return;
      }
      nativeCancelRaf(id);
    };
  }
}

let unityLifecycleQueue: Promise<void> = Promise.resolve();

export function resetUnityBrowserGuardsStateForTesting(): void {
  unityLifecycleQueue = Promise.resolve();
  unityRuntimeGuardState.mounted = false;
  unityRuntimeGuardState.isEmbedded = false;
  unityRuntimeGuardState.liveMatch = false;
  unityRuntimeGuardState.motionPreview = false;
  unityRuntimeGuardState.canvas = null;
  unityRuntimeGuardState.isIntersecting = true;
  unityRuntimeGuardState.isPageVisible = true;
  unityRuntimeGuardState.activeUntilMs = 0;
  unityRuntimeGuardState.bootDepth = 0;
  unityRuntimeGuardState.lastFrameAtMs = 0;
  unityRuntimeGuardState.renderedFrames = 0;
  unityRuntimeGuardState.throttledFrames = 0;
  unityRuntimeGuardState.suppressedKeyEvents = 0;
  unityRuntimeGuardState.suppressedPointerEvents = 0;
  syncPerfStateOnWindow();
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
  /** Keep visible recorded casts at display cadence even when the pointer is idle. */
  motionPreview?: boolean;
  traceparent?: string;
  browserAccessToken?: string;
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
  onResumeMatch?: () => void | Promise<void>;
  /** Invoked when the embedded Unity end-game / menu Replay button emits `replay_requested`. */
  onReplayMatch?: () => void | Promise<void>;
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
  signal: AbortSignal,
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
  const response = await readBuildDescriptor(url, signal);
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
    motionPreview = false,
    canvasId,
    width,
    height,
    buildId,
    traceparent,
    browserAccessToken,
    controller: externalController,
    manageControllerWindowLifecycle = true,
    sessionConfig,
    initialMode = "card_preview",
    initialCommands,
    showDefaultLoadingOverlay,
    showSessionRecoveryOverlay,
    onResumeMatch,
    onReplayMatch,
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
  const browserToken = useRef(browserAccessToken);
  browserToken.current = browserAccessToken;
  const traceRef = useRef(traceparent);
  traceRef.current = traceparent;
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
  const [resumePhase, setResumePhase] = useState<"idle" | "request" | "snapshot">("idle");
  const resuming = resumePhase !== "idle";
  const resumeRequested = useRef<symbol | undefined>(undefined);
  const resumeMatchRef = useRef(onResumeMatch);
  resumeMatchRef.current = onResumeMatch;
  const replayMatchRef = useRef(onReplayMatch);
  replayMatchRef.current = onReplayMatch;
  const lastHandledReplayEventRef = useRef<object | null>(null);
  // MatchReply can reuse a running player for a local replay. A pending
  // socket retry from the previous seat must never cover or resume over it.
  const recoveryEnabled = useRef(resolvedShowRecovery);
  recoveryEnabled.current = resolvedShowRecovery;
  useEffect(() => {
    if (resolvedShowRecovery) return;
    recoveryReason.current = undefined;
    resumeRequested.current = undefined;
    setResumePhase("idle");
    setCanReconnect(false);
    setSessionStatus(undefined);
  }, [resolvedShowRecovery]);
  const resumeWhenOnline = useCallback(async () => {
    if (!recoveryEnabled.current || resumeRequested.current || !resumeMatchRef.current || !navigator.onLine || document.hidden) return;
    const attempt = Symbol();
    resumeRequested.current = attempt;
    setResumePhase("request");
    try {
      await resumeMatchRef.current();
      if (resumeRequested.current === attempt) setResumePhase("snapshot");
    } catch {
      if (resumeRequested.current === attempt) {
        resumeRequested.current = undefined;
        setResumePhase("idle");
      }
    }
  }, []);
  useEffect(() => {
    if (!canReconnect || !resumeMatchRef.current || resumePhase === "request") return;
    // Keep one attempt through receipt refresh AND the Unity snapshot handshake.
    // A stalled attempt gets its own full timeout even if the player clicked manually.
    const timer = window.setTimeout(() => {
      if (resuming) {
        resumeRequested.current = undefined;
        setResumePhase("idle");
      } else void resumeWhenOnline();
    }, resuming ? 15000 : 3000);
    window.addEventListener("online", resumeWhenOnline);
    document.addEventListener("visibilitychange", resumeWhenOnline);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", resumeWhenOnline);
      document.removeEventListener("visibilitychange", resumeWhenOnline);
    };
  }, [canReconnect, resumePhase, resuming, resumeWhenOnline]);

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
      dispatchCommand: (payload: Record<string, unknown>) => {
        markEmbeddedUnityActivity(4500);
        return bridge.dispatchCommand(normalizeUnityBridgeCommand(payload));
      },
      dispatchBatch: (payloads: Record<string, unknown>[]) => {
        markEmbeddedUnityActivity(4500);
        return payloads.map((cmd) => bridge.dispatchCommand(normalizeUnityBridgeCommand(cmd)));
      },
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
      const evt = nextTelemetry.lastBridgeEvent;
      if (
        evt &&
        evt !== lastHandledReplayEventRef.current &&
        (evt.type.toLowerCase() === "replay_requested" ||
          String(evt.payload?.action ?? "").toLowerCase() === "replay_requested")
      ) {
        lastHandledReplayEventRef.current = evt;
        void replayMatchRef.current?.();
      }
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
    let startingModule: SpellsourceUnityInstance["Module"];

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
      if (!recoveryEnabled.current || !state || (state.canvas && state.canvas !== canvas)) return;
      const settled = ["live", "idle", "ended", "authenticationRequired"].includes(state.phase);
      if (settled) {
        recoveryReason.current = undefined;
        resumeRequested.current = undefined;
        setResumePhase("idle");
      } else if (state.phase === "reconnecting") {
        recoveryReason.current = state.message ?? recoveryReason.current ?? "Reconnecting…";
      }
      // A resumed socket can stall during synchronization. Keep the signed
      // seat retry armed until Unity acknowledges a live snapshot.
      setCanReconnect(Boolean(recoveryReason.current));
      setSessionStatus(recoveryReason.current);
      document.documentElement.dataset.gameSession = state.phase;
      if (state.phase === "live" || state.phase === "ended") {
        trackSpellsourceEvent("game_session_phase", { phase: state.phase });
      }
    };

    let resolvedBuild = buildId;
    const fail = unityFailureHandler(message => {
      setError(message);
      bridge.setBootError(message);
      onErrorRef.current?.(message);
    }, (source, cause) => reportClientFailure(source, cause, {
      buildId: resolvedBuild, canvas, traceparent: traceRef.current, heapBytes: (instance?.Module ?? startingModule)?.HEAPU32?.byteLength,
    }));
    const onContextLost = (event: Event) => {
      event.preventDefault();
      fail("unity.context", new Error((event as WebGLContextEvent).statusMessage || "WebGL context lost"));
    };

    ensureUnityBrowserGuardsInstalled();
    unityRuntimeGuardState.mounted = true;
    unityRuntimeGuardState.isEmbedded = !isFullscreen;
    unityRuntimeGuardState.canvas = canvas;
    unityRuntimeGuardState.isPageVisible = typeof document !== "undefined" ? !document.hidden : true;
    unityRuntimeGuardState.isIntersecting = true;
    markEmbeddedUnityActivity(5000);

    const frameEl = frameRef.current;
    let intersectionObserver: IntersectionObserver | undefined;
    if (!isFullscreen && frameEl && typeof IntersectionObserver === "function") {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          unityRuntimeGuardState.isIntersecting =
            entry.isIntersecting && entry.intersectionRatio > 0.05;
          if (unityRuntimeGuardState.isIntersecting) {
            markEmbeddedUnityActivity(2500);
          } else {
            syncPerfStateOnWindow();
          }
        },
        { threshold: [0, 0.05, 0.25] }
      );
      intersectionObserver.observe(frameEl);
    }

    const onVisibilityChange = () => {
      unityRuntimeGuardState.isPageVisible = !document.hidden;
      if (unityRuntimeGuardState.isPageVisible) {
        markEmbeddedUnityActivity(2500);
      } else {
        syncPerfStateOnWindow();
      }
    };
    const onFramePointerActivity = () => {
      markEmbeddedUnityActivity(4000);
    };
    const releaseGestures = isFullscreen ? undefined : routeEmbeddedGestures(canvas);
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (!isFullscreen && frameEl) {
      frameEl.addEventListener("pointerenter", onFramePointerActivity, { passive: true });
      frameEl.addEventListener("pointermove", onFramePointerActivity, { passive: true });
      frameEl.addEventListener("pointerdown", onFramePointerActivity, { passive: true });
      frameEl.addEventListener("wheel", onFramePointerActivity, { passive: true });
    }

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

    const descriptor = new AbortController();
    let bootPromise: Promise<{ Quit: () => Promise<void> }> | undefined;
    let quitPromise: Promise<void> | undefined;
    const quitOnce = (target?: { Quit?: () => Promise<void> }): Promise<void> => {
      if (!target?.Quit) return Promise.resolve();
      if (!quitPromise) {
        try {
          quitPromise = Promise.resolve(target.Quit()).catch(() => undefined);
        } catch {
          quitPromise = Promise.resolve();
        }
      }
      return quitPromise;
    };
    (async () => {
      const build = await resolveSpellsourceUnityBuild(descriptor.signal, buildId, unavailableErrorMessage);
      if (cancelled) return;
      resolvedBuild = build.buildId ?? buildId;
      setVersion(build.productVersion);
      if (isFullscreen) {
        document.documentElement.dataset.webglBuild = build.buildId ?? "legacy";
        document.documentElement.dataset.webglRevision = build.sourceRevision ?? "";
      }
      setStatus("Downloading");
      onProgressRef.current?.(0, "Downloading");
      // Serialize WebGL player lifecycle so a second WASM heap never allocates
      // while a previous instance is still booting or tearing down.
      await unityLifecycleQueue;
      if (cancelled) return;
      unityRuntimeGuardState.bootDepth += 1;
      let rawInstance: { Quit: () => Promise<void> } | undefined;
      try {
        await loadUnityLoaderScriptOnce(build.loaderUrl);
        if (cancelled) return;
        if (!window.createUnityInstance) throw new Error("Unity loader did not register createUnityInstance");

        bootPromise = window.createUnityInstance(
          canvas,
          {
            arguments: [],
            ...unityDiagnostics(message => {
              if (!cancelled) reportClientFailure("unity.runtime", message, {
                buildId: resolvedBuild, canvas, traceparent: traceRef.current,
              });
            }, message => { if (!cancelled) fail(instance ? "unity.runtime" : "unity.boot", message); }),
            // A failed heap growth can reject createUnityInstance before it returns a player.
            preRun: [(module: SpellsourceUnityInstance["Module"]) => { startingModule = module; }],
            // Keep credentials out of command-line arguments, URLs and Unity storage.
            getBrowserToken: () => browserToken.current ?? "",
            // Leave embedded DPR unset so Unity follows the browser across displays.
            ...(isFullscreen ? {devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2)} : {}),
            // Unity forwards unrelated window errors too. Always suppress its native
            // alert, but only attribute Unity failures to this player.
            errorHandler: (message: string, filename?: string) => {
              if (!cancelled && (/\babort\(|\bwasm-function|WebAssembly|out of memory|Unity web content/i.test(message)
                || [build.frameworkUrl, build.codeUrl, build.loaderUrl].some(url => url && (filename === url || message.includes(url))))) {
                fail("unity.runtime", message);
              }
              return true;
            },
            showBanner: (message: string, severity: string) => {
              if (!cancelled && severity === "error") fail(instance ? "unity.runtime" : "unity.boot", message);
            },
            webglContextAttributes: {
              preserveDrawingBuffer: false,
              powerPreference: isFullscreen ? 2 : 1,
            },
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
        rawInstance = await bootPromise;
      } finally {
        unityRuntimeGuardState.bootDepth = Math.max(0, unityRuntimeGuardState.bootDepth - 1);
      }
      if (!rawInstance) return;

      if (cancelled) {
        await quitOnce(rawInstance);
        return;
      }

      instance = rawInstance as SpellsourceUnityInstance;
      window.__spellsourceUnityInstance = instance;
      window.__spellsourceInspectUnityGameState = () => inspectUnityGameState(window);
      window.__spellsourceInspectUnitySessionAuth = () => inspectUnitySessionAuth(window);
      bridge.attachUnityInstance(instance);
      // Older pinned players only support the post-boot bridge. Keep their
      // account form covered until the host identity has been acknowledged.
      if (browserToken.current && /^4\.0\.(?:[0-9]|[1-3][0-9]|4[0-3])$/.test(build.productVersion ?? "")) {
        const deadline = Date.now() + 45000;
        let nextAttempt = 0;
        while (!cancelled && bridge.inspectUnitySessionAuth()?.token !== browserToken.current) {
          if (Date.now() >= deadline) throw new Error("Timed out configuring the browser session");
          if (Date.now() >= nextAttempt && bridge.inspectUnityGameState()?.ok) {
            instance.SendMessage?.("UnityWebComponentBridge", "ExecuteBridgeCommandJson",
              JSON.stringify({action:"configure_session",accessToken:browserToken.current,hideMenuNavigation:false}));
            nextAttempt = Date.now() + 5000;
          }
          await new Promise(resolve => window.setTimeout(resolve, 250));
        }
        if (cancelled) return;
      }
      setReady(true);
      onReadyRef.current?.(build, instance);
    })().catch((e: unknown) => {
      if (!cancelled) fail("unity.boot", e);
    }).finally(() => { startingModule = undefined; });

    return () => {
      cancelled = true;
      descriptor.abort();
      intersectionObserver?.disconnect();
      releaseGestures?.();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (!isFullscreen && frameEl) {
        frameEl.removeEventListener("pointerenter", onFramePointerActivity);
        frameEl.removeEventListener("pointermove", onFramePointerActivity);
        frameEl.removeEventListener("pointerdown", onFramePointerActivity);
        frameEl.removeEventListener("wheel", onFramePointerActivity);
      }
      if (unityRuntimeGuardState.canvas === canvas) {
        unityRuntimeGuardState.mounted = false;
        unityRuntimeGuardState.canvas = null;
        syncPerfStateOnWindow();
      }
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
      const pendingBoot = bootPromise;
      const activeInstance = instance;
      const immediateQuit = activeInstance ? quitOnce(activeInstance) : undefined;
      const teardown = async () => {
        if (immediateQuit) {
          await immediateQuit;
        } else if (pendingBoot) {
          const target = await pendingBoot.catch(() => undefined);
          await quitOnce(target);
        }
        if (!canvas.isConnected) {
          canvas.width = 0;
          canvas.height = 0;
        }
      };
      unityLifecycleQueue = unityLifecycleQueue.then(teardown, teardown);
    };
  }, [bridge, buildId, isFullscreen, unavailableErrorMessage]);

  // Intersection is a rendering hint for previews. A match needs Unity's normal
  // update cadence to consume subscription frames and answer heartbeats.
  useEffect(() => {
    unityRuntimeGuardState.liveMatch = initialMode === "live_match";
    unityRuntimeGuardState.motionPreview = motionPreview || initialMode === "vfx_preview";
    syncPerfStateOnWindow();
    return () => {
      unityRuntimeGuardState.liveMatch = false;
      unityRuntimeGuardState.motionPreview = false;
    };
  }, [initialMode, motionPreview]);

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
          <img
            src="/static/assets/spellsource.png"
            alt="Spellsource"
            style={{ width: "min(70vw, 480px)" }}
          />
          {error ? (
            <div style={{ maxWidth: 480, padding: "0 24px" }}>
              <div role="alert" style={{ color: "#fff", fontSize: 16, lineHeight: 1.5, marginBottom: 16 }}>
                {sanitizeWorkshopErrorText(error)}
              </div>
              <button type="button" style={recoveryButtonStyle} onClick={() => location.reload()}>Reload and restore session</button>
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
            <div style={{ color: "#fff", fontSize: 16, marginBottom: 16 }}>{sanitizeWorkshopErrorText(sessionStatus, "match")}</div>
            {canReconnect && onResumeMatch && <button type="button" style={recoveryButtonStyle} disabled={resuming} aria-busy={resuming}
              onClick={resumeWhenOnline}>{resuming ? "Reconnecting…" : "Reconnect to match"}</button>}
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
    autoPlay?: boolean;
    combat?: {sourceId: number; targetId: number; messages: unknown[]};
    inputs?: import("../../lib/battlefield-study").PreviewInput[];
    requiresTarget?: boolean;
    graveyardTargetId?: number;
    departingIds?: number[];
    targetId?: number;
    multiTarget?: boolean;
    untargeted?: boolean;
    statusKind?: string;
    stacks?: number;
  };
  previewPointerMode?: UnitySessionConfiguration["pointerMode"];
  traceparent?: string;
  matchId?: string;
  resumeAttempt?: number;
  onResumeMatch?: () => void | Promise<void>;
  /** Invoked when the embedded Unity end-game / menu Replay button emits `replay_requested`. */
  onReplayMatch?: () => void | Promise<void>;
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
function snapshotOpening(message: Record<string, unknown>) {
  type Actor = {id: number; owner?: number; hp?: number; location?: {zone?: string; player?: number}};
  const entities = (message.gameState as {entities?: Actor[]} | undefined)?.entities;
  if (!Array.isArray(entities)) return undefined;
  const viewer = message.localPlayerId ?? 0;
  const handCount = entities.filter(e => e.location?.zone === "HAND" &&
    (e.owner ?? e.location.player) === viewer).length;
  // Consecutive replies can have identical hands and actor IDs. A late
  // combat update from the previous reply can still damage or remove a unit.
  const units = entities.filter(e => e.location?.zone === "BATTLEFIELD");
  function matches(state: UnityInternalGameState) {
    if (state.localPlayerId !== viewer) return false;
    const board = [...state.localPlayer.battlefield, ...state.opposingPlayer.battlefield];
    return units.length === board.length && units.every(unit => board.some(current =>
      current.id === unit.id && current.owner === (unit.owner ?? unit.location?.player ?? 0) &&
      (unit.hp == null || current.hp === unit.hp)));
  }
  return {handCount, matches};
}

function snapshotHandMounted(bridge: UnityBridgeController, expectedCount: number, canvas: HTMLCanvasElement | null) {
  if (!expectedCount) return true;
  const hand = (window as Window & {__spellsourceHandLayout?: {
    count: number; left: number; right: number; width: number; height: number; top: number; bottom: number;
  }}).__spellsourceHandLayout;
  if (hand && hand.count === expectedCount && hand.width === canvas?.width && hand.height === canvas?.height &&
    hand.right > hand.left && hand.top > hand.bottom && hand.top > 0 && hand.bottom < hand.height &&
    hand.left < hand.width && hand.right > 0 && hand.left < hand.width * .75 && hand.right > hand.width * .25)
    return true;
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
  { live, recordedCast, liveCards, reviewSprites, cardsMap, serverGameMessage, playerKey, playerSecret, accessToken, controller, height, onResumeMatch, onReplayMatch, resumeAttempt = 0, matchId, traceparent, previewPointerMode },
  ref
) {
  const isLive = live ?? Boolean(playerKey);
  const initialModeRef = useRef<UnityAuthoringMode>(isLive ? "live_match" : "board_preview");
  const bridge = useMemo(
    () => controller ?? new UnityBridgeController(initialModeRef.current),
    [controller]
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
  // Keep primed hashes scoped to the Unity instance so reconnects and match
  // switches do not re-upload and re-decode the same PNGs into RuntimeCardArtCache.
  const primed = useMemo(() => new Set<string>(), [instance]);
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
    const skinLayers: Array<{ priority: number; id: string; json: string }> = [];
    const cards = Object.entries(liveCards).flatMap(([key, {cardDesc, artHash}]) => {
      const cardId = cardDesc.id || key;
      if (!cardId || cardId === "hidden") return [];
      if (cardDesc.art?.skinOverridesJson) {
        const type = String(cardDesc.type ?? "").toUpperCase();
        const priority = type === "FORMAT" ? 2 : type === "MISC_CONTENT" ? 1 : 3;
        skinLayers.push({ priority, id: cardId, json: cardDesc.art.skinOverridesJson });
      }
      const named = cardDesc.art?.sprite?.named;
      const hash = previews.get(key)?.hash ?? contentAddressedArtHash(named ?? artHash);
      const spriteNamed = hash ? "/art/" + hash + ".png" : named || null;
      if (spriteNamed && !hash && /[:/\\]/.test(spriteNamed)) return [];
      return [{
        cardId,
        spriteNamed,
        particleHierarchyJson: cardDesc.art?.particleHierarchyJson || null,
        statusVisualJson: cardDesc.art?.statusVisualJson || null,
        vfxProgramJson: cardDesc.art?.vfxProgramJson || null,
      }];
    });
    let mergedSkinOverridesJson: string | null = null;
    if (skinLayers.length > 0) {
      skinLayers.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
      const merged: Record<string, unknown> = {};
      for (const layer of skinLayers) {
        try {
          const parsed = JSON.parse(layer.json) as Record<string, unknown>;
          for (const section of ["slots", "sprites", "paths"]) {
            if (parsed[section] && typeof parsed[section] === "object" && !Array.isArray(parsed[section])) {
              merged[section] = {
                ...(merged[section] as Record<string, unknown> | undefined),
                ...(parsed[section] as Record<string, unknown>),
              };
            }
          }
        } catch {
          // Ignore malformed draft skin JSON until fixed.
        }
      }
      if (Object.keys(merged).length > 0) mergedSkinOverridesJson = JSON.stringify(merged);
    }
    if (cards.length || mergedSkinOverridesJson) instance.SendMessage?.("UnityWebComponentBridge", "ExecuteBridgeCommandJson",
      JSON.stringify({
        action: "update_match_art",
        sessionId: matchId,
        cards,
        ...(mergedSkinOverridesJson ? { skinOverridesJson: mergedSkinOverridesJson } : {}),
      }));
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
    const confirmLiveSeat = () => {
      setDisplayedMatch(matchId);
      setReadySeat(matchId);
      setConnectionError("");
      window.clearInterval(timer);
      window.removeEventListener("spellsource-session", watchSeat);
    };
    const watchSeat = (event: Event) => {
      const detail = (event as CustomEvent<{canvas?: HTMLCanvasElement; phase?: string}>).detail;
      if (!lastConnect || detail?.canvas !== playerCanvas.current) return;
      if (detail.phase === "synchronizing") synchronized = true;
      if (synchronized && detail.phase === "live") confirmLiveSeat();
    };
    window.addEventListener("spellsource-session", watchSeat);
    let deadline = Date.now() + 60_000;
    const resetDeadline = () => {
      if (!document.hidden) {
        deadline = Date.now() + 60_000;
        if (lastConnect) lastConnect = Date.now();
      }
    };
    document.addEventListener("visibilitychange", resetDeadline);
    window.addEventListener("online", resetDeadline);
    const send = (command: Record<string, unknown>) =>
      instance.SendMessage?.("UnityWebComponentBridge", "ExecuteBridgeCommandJson", JSON.stringify(command));
    const timer = window.setInterval(() => {
      if (document.hidden || !navigator.onLine) return;
      if (Date.now() >= deadline) {
        window.clearInterval(timer);
        setConnectionError("The game did not connect. Reconnect to this match to try again.");
        if (receiptRecovery) window.dispatchEvent(new CustomEvent("spellsource-session", {
          detail: {canvas: playerCanvas.current, phase: "reconnecting"}
        }));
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
        // The canvas can switch replies between Unity's synchronizing and live
        // events. A live snapshot also acknowledges the seat and ends recovery.
        confirmLiveSeat();
        if (playerCanvas.current) window.dispatchEvent(new CustomEvent("spellsource-session", {
          detail: {canvas: playerCanvas.current, phase: "live"}
        }));
      } else if (Date.now() - lastConnect >= 12000) {
        // A cached, matching Unity login bypasses the authentication branch above.
        if (!lastLogin && !lastConnect) {
          send({ action: "configure_session", embeddedMatch: true, receiptRecovery, hideMenuNavigation: false });
        }
        synchronized = state.sessionPhase === "Synchronizing";
        lastConnect = Date.now();
        send({ action: "connect_authoring_match", sessionId: matchId, playerKey, playerSecret, hideMenuNavigation: false });
      }
    }, 500);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("spellsource-session", watchSeat);
      document.removeEventListener("visibilitychange", resetDeadline);
      window.removeEventListener("online", resetDeadline);
    };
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
    // The first native report may still describe the menu, the previous POV
    // or an empty tray. Only an empty *fixture* can skip the hand check.
    const opening = snapshotOpening(serverGameMessage);
    let starting = false;
    let lastRefresh = Date.now();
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
      // A slow WebGL boot can finish routing to the menu after the first
      // snapshot. Replay the local fixture while the recorded cast is pending.
      const onBoard = state.currentRoute === battlefieldRoute;
      if (!onBoard && !recordedCast) return;
      // A view may still be leaving its pool when the first input runs.
      // Only retry a rejected start. Never rewind a turn that actually began.
      if (starting && state.recordedCastPhase !== "missing_actor") {
        if (state.recordedInput !== "preparing" && state.recordedCastPhase !== "idle")
          window.clearInterval(timer);
        return;
      }
      const count = opening?.handCount ?? state.localPlayer.handCount;
      const fresh = !recordedCast || ((!state.recordedCastPhase || state.recordedCastPhase === "idle") &&
        (!opening || opening.matches(state)));
      if (onBoard && fresh && state.localPlayer.handCount === count && snapshotHandMounted(bridge, count, playerCanvas.current)) {
        stableSince ||= Date.now();
        if (Date.now() - stableSince > (recordedCast?.autoPlay === false ? 350 : 2200)) {
          if (!recordedCast) window.clearInterval(timer);
          else {
            starting = true;
            bridge.dispatchCommand({action: "play_recorded_cast", ...recordedCast});
          }
        }
        return;
      }
      stableSince = 0;
      if (attempts >= 3) return; // A slow device can still finish mounting before the deadline.
      if (Date.now() - lastRefresh < 1500) return;
      lastRefresh = Date.now();
      attempts++;
      starting = false;
      bridge.dispatchCommand({action: "load_visual_snapshot", serverGameMessage});
    }, 250);
    return () => window.clearInterval(timer);
  }, [bridge, instance, isLive, serverGameMessage, recordedCast]);

  return (
    <div style={{position:"relative"}}>
    <SpellsourceWebGLCanvas
      ref={ref}
      traceparent={traceparent}
      canvasRefOut={playerCanvas}
      layout="embedded"
      controller={bridge}
      sessionConfig={isLive && accessToken ? undefined : sessionConfig}
      onReady={(_, unity) => setInstance(unity)}
      initialMode={isLive ? "live_match" : "board_preview"}
      motionPreview={Boolean(recordedCast)}
      showDefaultLoadingOverlay
      showSessionRecoveryOverlay={isLive}
      onResumeMatch={onResumeMatch}
      onReplayMatch={onReplayMatch}
      containerStyle={{ height: height ?? "auto", minHeight: 0, aspectRatio: height ? undefined : "var(--battlefield-aspect, 16 / 9)" }}
      canvasStyle={{ position: "absolute", inset: 0 }}
    />
    {matchId && (displayedMatch ?? firstMatch.current) !== matchId && !connectionError &&
      <div role="status" data-testid="switching-match" style={{position:"absolute",inset:0,display:"grid",placeItems:"center",background:"#211d32",color:"white"}}>
        Connecting to match…
      </div>}
    {connectionError && !receiptRecovery && <p role="alert">{connectionError} <button onClick={onResumeMatch ?? (() => setConnectAttempt(n => n + 1))}>Reconnect</button></p>}
    </div>
  );
});

export interface VfxAuthoringProps {
  caster?: string;
  target?: string;
  spellCardId?: string;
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
    { hierarchyJson, caster, target, spellCardId, playbackAction = "simulate", simulationTime = 0.6, controller, height = 420 },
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

    // A seek must not instantiate a fresh hierarchy or reset its random seeds.
    useEffect(() => {
      bridge.dispatchCommand({ action: "set_authoring_mode", mode: "vfx_preview", hierarchyJson, caster, target, spellCardId, simulationTime: 0 });
    }, [bridge, hierarchyJson, caster, target, spellCardId]);

    useEffect(() => {
      bridge.dispatchCommand({ action: "control_particles", playbackAction, simulationTime });
    }, [bridge, hierarchyJson, caster, target, spellCardId, playbackAction, simulationTime]);

    return (
      <SpellsourceWebGLCanvas
        ref={ref}
        layout="embedded"
        controller={bridge}
        initialMode="vfx_preview"
        onReady={(_, unity) => setInstance(unity)}
        containerStyle={{ height, minHeight: 0, border: 0, borderRadius: 0 }}
      />
    );
  }
);

export default SpellsourceWebGLCanvas;
