import {summarizeLuauValidation, type LuauValidation} from "../../lib/luau-validation";
import {VfxAuthoring} from "../webgl/SpellsourceWebGLCanvas";
import React, {useEffect, useRef, useState} from "react";
import type {UnityVfxFrameMetrics, UnityVfxMetrics} from "../../server/native-hand-worker";
import {vfxCritique} from "../../lib/vfx-critique";

export interface VfxPreviewPayload {
  renderer?: string;
  scriptEvaluation?: string;
  luauValidation?: LuauValidation;
  filmstripUrl?: string;
  animatedUrl?: string;
  width?: number;
  height?: number;
  panelWidth?: number;
  panelHeight?: number;
  metrics?: Partial<UnityVfxMetrics>;
  frames?: UnityVfxFrameMetrics[];
}

const button: React.CSSProperties = {
  background: "#252647", color: "#dcdef8", border: "1px solid #555786",
  font: "inherit", lineHeight: "20px", padding: "2px 8px", cursor: "pointer",
};
const row: React.CSSProperties = {display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6};

export function VfxFilmstripPreview({title, preview, fallbackSrc, onOpenWebgl, hierarchyJson, spellCardId}: {
  title: string;
  preview: VfxPreviewPayload;
  fallbackSrc?: string | null;
  onOpenWebgl?: () => void;
  hierarchyJson?: string;
  spellCardId?: string;
}) {
  const animation = preview.animatedUrl;
  const strip = preview.filmstripUrl || fallbackSrc;
  const [mode, setMode] = useState<"animated" | "filmstrip">(animation ? "animated" : "filmstrip");
  const [compare, setCompare] = useState(false);
  const [display, setDisplay] = useState({zoom: 1, dpr: 1, beside: false});
  const {zoom, dpr, beside} = display;
  const [panel, setPanel] = useState<number | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const crop = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLDivElement>(null);
  const w = preview.panelWidth ?? 256;
  const h = preview.panelHeight ?? 192;
  const frames = preview.frames?.filter(f => f.inFilmstrip) ?? [];
  const cols = Math.max(1, Math.round((preview.width ?? w) / w));
  const frame = panel == null ? undefined : frames[panel];
  const live = Boolean(compare && hierarchyJson && frame && !["removed", "refresh"].includes(frame.phase));
  const src = mode === "animated" && animation && !frame ? animation : strip;
  const m = preview.metrics;

  useEffect(() => {
    const el = viewport.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      // Keep the frame and controls together in short landscape windows.
      const dpr = window.devicePixelRatio || 1;
      // Prefer side-by-side when it preserves the same whole-pixel zoom.
      const available = window.innerHeight - 172;
      const single = Math.min(el.clientWidth / w, available / h);
      const across = Math.min((el.clientWidth - 8) / (2 * w), (available - 20) / h);
      const stacked = Math.min(el.clientWidth / w, (available - 48) / (2 * h));
      const beside = live && Math.floor(across * dpr) >= Math.max(1, Math.floor(stacked * dpr));
      const scale = live ? (beside ? across : stacked) : single;
      setDisplay({zoom: Math.max(1, Math.floor(scale * dpr)) / dpr, dpr, beside});
    };
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [w, h, live]);

  useEffect(() => {
    // At fractional DPR a half-covered boundary blends an entire row with the panel header.
    // Snap the clipping rectangle as well as the distance between consecutive texels.
    for (const box of [crop.current, player.current]) {
      if (!box) continue;
      box.style.left = box.style.top = "0px";
      const {left, top} = box.getBoundingClientRect();
      box.style.left = (Math.round(left * dpr) / dpr - left) + "px";
      box.style.top = (Math.round(top * dpr) / dpr - top) + "px";
    }
  }, [display, frame, mode, src, live]);

  if (!src) return null;
  const whole = !frame && (mode === "filmstrip" || !animation);
  const stripZoom = Math.max(1, Math.floor(dpr)) / dpr;
  const pitch = m?.texelToScreenRatio;
  const x = (panel ?? 0) % cols * w;
  const y = Math.floor((panel ?? 0) / cols) * (h + 16) + 16;
  function toggle() {
    setCompare(false);
    setPanel(null);
    setMode(mode === "animated" ? "filmstrip" : "animated");
  }
  return (
    <section data-testid="vfx-filmstrip-preview" data-view-mode={frame ? "frame" : mode}
      style={{display: "grid", gridTemplateColumns: "minmax(0, 1fr)", minWidth: 0, gap: 8, padding: 10,
        background: "#16162d", color: "#f0eeff", border: "1px solid #41446b",
        font: "16px/20px compasspromedium, monospace"}}>
      <div style={{...row, justifyContent: "space-between"}}>
        <span>{title}</span>
        <div style={row}>
          {frame && <button type="button" style={button} onClick={() => {
            setCompare(false);
            setPanel(null);
            setMode(animation ? "animated" : "filmstrip");
          }}>{animation ? "Resume" : "All frames"}</button>}
          {animation && strip && <button type="button" data-testid="vfx-preview-toggle" style={button}
            onClick={toggle}>{mode === "animated" ? "Filmstrip" : "Animated"}</button>}
          {hierarchyJson && frames.length > 0 && <button type="button" style={button} aria-pressed={compare}
            data-testid="vfx-compare-unity" onClick={() => {
              if (!compare && panel == null) setPanel(0);
              setCompare(!compare);
            }}>{compare ? "Close Unity" : "Compare in Unity"}</button>}
          {onOpenWebgl && <button type="button" data-testid="multimedia-preview-vfx-btn" style={button}
            onClick={onOpenWebgl}>WebGL</button>}
        </div>
      </div>
      <div ref={viewport} style={{overflow: "auto", paddingBlock: 1, background: "#101023",
        display: "grid", gap: 8, gridTemplateColumns: live && beside ? "1fr 1fr" : "1fr"}}>
        <div style={{margin: "auto"}}>
          {live && frame && <div style={{textAlign: "center"}}>Filmstrip · {frame.ms} ms</div>}
          <div ref={crop} style={whole ? {width: "max-content", position: "relative"} : {overflow: "hidden", position: "relative",
            width: w * zoom, height: h * zoom}}>
            <img alt={frame ? `${title} at ${frame.ms} ms` : `${title} (${mode})`} src={src}
              style={{display: "block", imageRendering: "pixelated", maxWidth: "none",
                width: whole ? (preview.width ? preview.width * stripZoom : undefined) : frame ? cols * w * zoom : w * zoom,
                ...(frame ? {position: "absolute", left: -x * zoom, top: -y * zoom} : {})}} />
          </div>
        </div>
        {live && frame && hierarchyJson && <div style={{margin: "auto"}}>
          <div style={{textAlign: "center"}}>WebGL · {frame.ms} ms</div>
          <div ref={player} style={{width: w * zoom, position: "relative"}}>
            <VfxAuthoring hierarchyJson={hierarchyJson} caster={m?.caster} target={m?.target}
              spellCardId={spellCardId} height={h * zoom} simulationTime={frame.ms / 1000} />
          </div>
        </div>}
      </div>
      {compare && frame && !live && <div>Use the battlefield to verify refresh and removal.</div>}
      {strip && frames.length > 0 && <div style={{display: "flex", gap: 2, overflowX: "auto"}}>
        {frames.map((f, i) => <button type="button" key={f.ms} aria-pressed={i === panel}
          aria-label={`${f.phase} at ${f.ms} ms`} onClick={() => setPanel(i)}
          style={{...button, flex: "1 0 auto", padding: "2px 6px", border: 0,
            background: i === panel ? "#353970" : "#242443", color: f.clipped ? "#ffab84" : "#85e9db"}}>
          {f.ms}
        </button>)}
      </div>}
      {frame && <div>{frame.phase.replaceAll("_", " ")} · {frame.ms} ms · {frame.occupiedPixels} px
        {frame.headCel != null && frame.headCel >= 0 && ` · head cel ${frame.headCel + 1}`}
        {frame.targetOffsetPx?.some(n => n !== 0) && ` · target offset (${frame.targetOffsetPx.join(", ")}) px`}
        {frame.opaqueActorPct != null && ` · ${frame.opaqueActorPct}% opaque overlap`}</div>}
      {m && <div style={{...row, columnGap: 14, color: "#b8bfdf"}}>
        {m.motionFps && m.celFps && <span>{m.motionFps} FPS motion · {m.celFps} FPS cels</span>}
        {m.playback === "plan" && <span>Luau plan</span>}
        {m.target && <span>{m.caster && `${m.caster} → `}{m.target}</span>}
        {!!pitch && <span>Pitch {pitch}× in Unity · {Number((pitch * (whole ? stripZoom : zoom) * dpr).toFixed(3))}× on screen</span>}
        {m.effectToActorSizeRatio != null && <span>Footprint {m.effectToActorSizeRatio}× actor</span>}
        {m.peakActiveParticles != null && <span>Peak {m.peakActiveParticles} particles</span>}
        {!!m.visibleFlightFrames && <span>{m.visibleFlightFrames} flight frames</span>}
        {!!m.apparentVelocityPxPerSec && <span>{Math.round(m.apparentVelocityPxPerSec)} px/s</span>}
        {m.afterEndOccupiedPixels != null && <span>{m.afterEndOccupiedPixels} px after end</span>}
      </div>}
      {preview.luauValidation && <div>Luau probes · {summarizeLuauValidation(preview.luauValidation)}</div>}
      {preview.scriptEvaluation === "not_evaluated" &&
        <div role="alert" style={{color: "#ffbb91"}}>This preview did not run the Luau script.</div>}
      {vfxCritique(m?.warnings ?? []).map(hint => <div key={hint} style={{color: "#ffbb91"}}>{hint}</div>)}
      {preview.renderer === "cel-strip-fallback" && <div>Source cels only · Unity unavailable</div>}
    </section>
  );
}
