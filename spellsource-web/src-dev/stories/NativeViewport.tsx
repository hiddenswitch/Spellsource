import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import {BattlefieldAuthoring, VfxAuthoring, type SpellsourceWebGLCanvasHandle} from "../../src/components/webgl/SpellsourceWebGLCanvas";

import {useNativeControls} from "./native-controls";
import screens from "./viewports.json";

type NativePanel = "menu" | "graveyard" | "edgeTooltip" | "history";
type NativeTarget = {name: string; label: string; parentName: string; fx: number; fy: number; xMin:number; xMax:number; yMax: number};
type NativeWindow = Window & {__lastUnityWebComponentBridgeEvent?: string | {uiTargets?: NativeTarget[]};
  __spellsourceHandLayout?: {width: number; height: number; count: number; right: number; hovered: number;
    bottom: number; top: number; expanded: boolean}};
export function uiTargets(handle: SpellsourceWebGLCanvasHandle) {
  handle.dispatchCommand({action: "get_ui_targets"});
  const raw = (window as NativeWindow).__lastUnityWebComponentBridgeEvent;
  return ((typeof raw === "string" ? JSON.parse(raw) : raw)?.uiTargets ?? []) as NativeTarget[];
}
function point(canvas: HTMLCanvasElement, fx: number, fy: number, click: boolean, touch = false) {
  const bounds = canvas.getBoundingClientRect();
  const event = {bubbles: true, clientX: Math.floor(bounds.left + bounds.width * fx), clientY: Math.floor(bounds.top + bounds.height * fy), button: 0};
  if (touch && typeof Touch === "function") {
    const finger = new Touch({identifier: 1, target: canvas, clientX: event.clientX, clientY: event.clientY,
      pageX: event.clientX + window.scrollX, pageY: event.clientY + window.scrollY,
      screenX: event.clientX + window.screenX, screenY: event.clientY + window.screenY});
    canvas.dispatchEvent(new TouchEvent("touchstart", {bubbles: true, cancelable: true, touches: [finger], changedTouches: [finger], targetTouches:[finger]}));
    window.setTimeout(() => canvas.dispatchEvent(new TouchEvent("touchend", {bubbles: true, cancelable: true, changedTouches:[finger]})), 100);
    return;
  }
  canvas.dispatchEvent(new MouseEvent("mousemove", event));
  if (click) {
    canvas.dispatchEvent(new MouseEvent("mousedown", {...event, buttons: 1}));
    window.setTimeout(() => canvas.dispatchEvent(new MouseEvent("mouseup", event)), 100);
  }
}
type Props = {message: {gameState: {entities: unknown[]}}; panel?: NativePanel; cast?: {source: number; target?: number}} | {hierarchy: string};

export function NativeViewport(props: Props & {onReady?: (player: SpellsourceWebGLCanvasHandle) => void}) {
  const {screenSize,pointerMode} = useNativeControls();
  const preset = screenSize === "auto" ? undefined : screens[screenSize];
  const container = useRef<HTMLDivElement>(null);
  const player = useRef<SpellsourceWebGLCanvasHandle>(null);
  const [height, setHeight] = useState(0);
  const [ready, setReady] = useState(false);
  const message = "message" in props ? props.message : undefined;
  const panel = "message" in props ? props.panel : undefined;
  const cast = "message" in props ? props.cast : undefined;
  const hierarchy = "hierarchy" in props ? props.hierarchy : undefined;
  useLayoutEffect(() => {
    // Scale the manager's iframe so Unity still measures the full emulated device.
    const frame = window.frameElement as HTMLElement | null;
    const pane = frame?.parentElement;
    if (!preset || frame?.id !== "storybook-preview-iframe" || !pane) return;
    const {width, height} = preset;
    const previous = {width: frame.style.width, height: frame.style.height,
      marginLeft: frame.style.marginLeft, marginRight: frame.style.marginRight,
      transform: frame.style.transform, transformOrigin: frame.style.transformOrigin};
    const fit = () => {
      const scale = Math.min(1, pane.clientWidth / width, pane.clientHeight / height);
      const left = Math.max(0, (pane.clientWidth - width * scale) / 2);
      Object.assign(frame.style, {width: `${width}px`, height: `${height}px`,
        marginLeft: "0", marginRight: "0", transformOrigin: "top left", transform: `translateX(${left}px) scale(${scale})`});
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(pane);
    const restore = () => {
      observer.disconnect();
      Object.assign(frame.style, previous);
      window.removeEventListener("pagehide", restore);
    };
    window.addEventListener("pagehide", restore);
    return restore;
  }, [preset]);
  useLayoutEffect(() => {
    const target = container.current!;
    const measure = () => setHeight(Math.round(target.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setReady(false);
    let stableSince = 0;
    let boardMounted = false;
    let lastInput = 0;
    let castRequested = false;
    let graveyardAttempts = 0;
    const timer = window.setInterval(() => {
      const state = player.current?.inspectUnityGameState();
      if (!state?.ok) return;
      const hand = (window as Window & {__spellsourceHandLayout?: {width: number; count: number; right: number}}).__spellsourceHandLayout;
      const touch = pointerMode === "touch" || pointerMode === "auto" && !matchMedia("(hover: hover) and (pointer: fine)").matches;
      const touchHand = touch && message && state.currentRoute === 12
        ? uiTargets(player.current!).filter(t => t.parentName.endsWith("/Hand")) : [];
      const shown = message
        ? state.currentRoute === 12 && state.totalEntityCount === message.gameState.entities.length &&
          (!state.localPlayer.handCount || (touch ? touchHand.length === state.localPlayer.handCount && touchHand.some(t=>t.fx>.4) :
            Boolean(hand && hand.count === state.localPlayer.handCount && hand.right > hand.width / 2)))
        : state.activeParticleCount > 0;
      if (!boardMounted) {
        if (!shown) { stableSince = 0; return; }
        stableSince ||= performance.now();
        if (performance.now() - stableSince < 2400) return;
        // A native dialog can remove the hand's hit targets while the board remains mounted.
        boardMounted = true;
      }
      const handle = player.current;
      const canvas = handle?.getCanvas();
      if (!handle || !canvas?.isConnected) return;
      if (cast) {
        if (!castRequested) {
          handle.dispatchCommand({action: "play_recorded_cast", sourceId: cast.source, targetId: cast.target});
          castRequested = true;
        }
        if (!(state.completedRecordedCasts && state.recordedCastVisible)) return;
      }
      if (panel) {
        const targets = uiTargets(handle);
        const layout = (window as NativeWindow).__spellsourceHandLayout;
        const hasHistoryCell = targets.some(target => target.parentName.includes("Power History") &&
          /^\d+ sourceLocal=(true|false) /i.test(target.name) &&
          target.fx >= 0 && target.fx <= 1 && target.fy >= 0 && target.fy <= 1);
        const open = panel === "menu" ? targets.some(t => t.label.toLowerCase() === "resume") :
          panel === "graveyard" ? targets.some(t => t.name.includes("Back") && t.parentName.includes("Dialog")) :
          panel === "edgeTooltip" ? (touch ? touchHand.some(t => t.fy < .55) : Boolean(layout?.hovered)) : hasHistoryCell;
        if (!open) {
          if (performance.now() - lastInput < 1600) return;
          lastInput = performance.now();
          if (panel === "menu") {
            const menu = targets.find(t => t.name === "Button - Hamburger");
            if (menu) point(canvas, menu.fx, menu.fy, true);
          }
          if (panel === "graveyard") {
            const stone = targets.find(t => t.label === "Enemy Graveyard");
            if (stone) {
              // On narrow phones the top menu can cover the center of the tombstone's collider.
              const sample = touch ? [.35, 0, .5] : [0, .35];
              const fy = stone.fy + (stone.yMax - stone.fy) * sample[graveyardAttempts++ % sample.length];
              point(canvas, stone.fx, fy, true, touch);
            }
          }
          if (panel === "edgeTooltip" && touch) point(canvas, .5, .97, true, true);
          if (panel === "edgeTooltip" && !touch && layout) {
            const edge = targets.filter(t => t.parentName.endsWith("/Hand")).sort((a,b) => a.fx-b.fx)[0];
            if (edge) point(canvas, edge.fx, layout.expanded ? 1 - (layout.bottom+(layout.top-layout.bottom)*.65)/layout.height : edge.fy, false);
          }
          return;
        }
      }
      props.onReady?.(handle);
      setReady(true);
      window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [message, hierarchy, height, panel, pointerMode, screenSize, cast?.source, cast?.target, props.onReady]);
  return <div style={{height:"100dvh",width:"100%",overflow:"auto"}}><div ref={container} data-native-ready={ready} data-pointer-mode={pointerMode} data-screen-size={screenSize} style={{width: preset?.width ?? "100%", height: preset?.height ?? "100dvh"}}>
    <style>{'[data-native-ready] [data-testid="spellsource-webgl-embedded-root"] { border: 0 !important; border-radius: 0 !important; }'}</style>
    {height > 0 && (message ? <BattlefieldAuthoring previewPointerMode={pointerMode} ref={player} height={height} serverGameMessage={message} /> :
      <VfxAuthoring ref={player} height={height} hierarchyJson={hierarchy!} simulationTime={0.4} />)}
  </div></div>;
}
