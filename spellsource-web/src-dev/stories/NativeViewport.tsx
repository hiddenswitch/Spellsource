import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import {BattlefieldAuthoring, VfxAuthoring, type SpellsourceWebGLCanvasHandle} from "../../src/components/webgl/SpellsourceWebGLCanvas";

import {useNativeControls} from "./native-controls";
import screens from "./viewports.json";

type NativePanel = "menu" | "graveyard" | "edgeTooltip" | "history";
type NativeTarget = {name: string; label: string; parentName: string; fx: number; fy: number};
type NativeWindow = Window & {__lastUnityWebComponentBridgeEvent?: string | {uiTargets?: NativeTarget[]};
  __spellsourceHandLayout?: {width: number; height: number; count: number; right: number; hovered: number;
    bottom: number; top: number; expanded: boolean}};
function uiTargets(handle: SpellsourceWebGLCanvasHandle) {
  handle.dispatchCommand({action: "get_ui_targets"});
  const raw = (window as NativeWindow).__lastUnityWebComponentBridgeEvent;
  return ((typeof raw === "string" ? JSON.parse(raw) : raw)?.uiTargets ?? []) as NativeTarget[];
}
function point(canvas: HTMLCanvasElement, fx: number, fy: number, click: boolean) {
  const bounds = canvas.getBoundingClientRect();
  const event = {bubbles: true, clientX: bounds.left + bounds.width * fx, clientY: bounds.top + bounds.height * fy, button: 0};
  canvas.dispatchEvent(new MouseEvent("mousemove", event));
  if (click) {
    canvas.dispatchEvent(new MouseEvent("mousedown", {...event, buttons: 1}));
    window.setTimeout(() => canvas.dispatchEvent(new MouseEvent("mouseup", event)), 100);
  }
}
type Props = {message: {gameState: {entities: unknown[]}}; panel?: NativePanel} | {hierarchy: string};

export function NativeViewport(props: Props) {
  const {screenSize,pointerMode} = useNativeControls();
  const preset = screenSize === "auto" ? undefined : screens[screenSize];
  const container = useRef<HTMLDivElement>(null);
  const player = useRef<SpellsourceWebGLCanvasHandle>(null);
  const [height, setHeight] = useState(0);
  const [ready, setReady] = useState(false);
  const message = "message" in props ? props.message : undefined;
  const panel = "message" in props ? props.panel : undefined;
  const hierarchy = "hierarchy" in props ? props.hierarchy : undefined;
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
    let lastInput = 0;
    const timer = window.setInterval(() => {
      const state = player.current?.inspectUnityGameState();
      if (!state?.ok) return;
      const hand = (window as Window & {__spellsourceHandLayout?: {width: number; count: number; right: number}}).__spellsourceHandLayout;
      const shown = message
        ? state.currentRoute === 12 && state.totalEntityCount === message.gameState.entities.length &&
          (!state.localPlayer.handCount || Boolean(hand && hand.count === state.localPlayer.handCount && hand.right > hand.width / 2))
        : state.activeParticleCount > 0;
      if (!shown) { stableSince = 0; return; }
      stableSince ||= performance.now();
      if (performance.now() - stableSince < 2400) return;
      const handle = player.current;
      const canvas = handle?.getCanvas();
      if (!handle || !canvas?.isConnected) return;
      if (panel) {
        const targets = uiTargets(handle);
        const layout = (window as NativeWindow).__spellsourceHandLayout;
        const open = panel === "menu" ? targets.some(t => t.label === "RESUME") :
          panel === "graveyard" ? targets.some(t => t.name.includes("Back") && t.parentName.includes("Dialog")) :
          panel === "edgeTooltip" ? Boolean(layout?.hovered) : (state.powerHistoryCount ?? 0) > 0;
        if (!open) {
          if (performance.now() - lastInput < 1600) return;
          lastInput = performance.now();
          if (panel === "menu") {
            const menu = targets.find(t => t.name === "Button - Hamburger");
            if (menu) point(canvas, menu.fx, menu.fy, true);
          }
          if (panel === "graveyard") {
            const stone = targets.find(t => t.label === "Enemy Graveyard");
            point(canvas, stone?.fx ?? .505, stone?.fy ?? (layout?.expanded ? .19 : .084), true);
          }
          if (panel === "edgeTooltip" && layout) {
            const edge = targets.filter(t => t.parentName.endsWith("/Hand")).sort((a,b) => a.fx-b.fx)[0];
            if (edge) point(canvas, edge.fx, layout.expanded ? 1 - (layout.bottom+(layout.top-layout.bottom)*.65)/layout.height : edge.fy, false);
          }
          return;
        }
      }
      setReady(true);
      window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [message, hierarchy, height, panel, pointerMode, screenSize]);
  return <div style={{height:"100dvh",width:"100%",overflow:"auto"}}><div ref={container} data-native-ready={ready} data-pointer-mode={pointerMode} data-screen-size={screenSize} style={{width: preset?.width ?? "100%", height: preset?.height ?? "100dvh"}}>
    {height > 0 && (message ? <BattlefieldAuthoring previewPointerMode={pointerMode} ref={player} height={height} serverGameMessage={message} /> :
      <VfxAuthoring ref={player} height={height} hierarchyJson={hierarchy!} simulationTime={0.4} />)}
  </div></div>;
}
