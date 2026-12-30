import {summarizeLuauValidation, type LuauValidation} from "../../lib/luau-validation";
import {VfxAuthoring} from "../webgl/SpellsourceWebGLCanvas";
import React, {useEffect, useRef, useState} from "react";
import type {UnityVfxFrameMetrics, UnityVfxMetrics} from "../../server/native-hand-worker";
import {vfxCritique} from "../../lib/vfx-critique";

import {StudyPresentation, type StudyFile} from "./StudyPresentation";
import art from "./ArtworkReply.module.css";
import styles from "./StudyPresentation.module.css";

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

const row: React.CSSProperties = {display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6};

export function VfxFilmstripPreview({title, preview, fallbackSrc, onOpenWebgl, hierarchyJson, spellCardId, cardSrc, card, status}: {
  cardSrc?: string | null;
  card?: React.ReactNode;
  status?: React.ReactNode;
  title: string;
  preview: VfxPreviewPayload;
  fallbackSrc?: string | null;
  onOpenWebgl?: () => void;
  hierarchyJson?: string;
  spellCardId?: string;
}) {
  const animation = preview.animatedUrl;
  const strip = preview.filmstripUrl || fallbackSrc;
  const [selected, select] = useState<string>();
  const [screenPitch, setScreenPitch] = useState(1);
  const mode = cardSrc && selected === cardSrc ? "card" : !animation || (strip && selected === strip) ? "filmstrip" : "animated";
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
  const src = frame || mode === "filmstrip" ? strip : mode === "card" ? cardSrc : animation;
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
  }, [w, h, live, !!frame]);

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
  const pitch = m?.texelToScreenRatio;
  const x = (panel ?? 0) % cols * w;
  const y = Math.floor((panel ?? 0) / cols) * (h + 16) + 16;
  const name = spellCardId || title;
  const files: StudyFile[] = [];
  if (animation) files.push({src: animation, name: name + "-preview.webp", label: title + " (animated)", tab: "Animation", animationSize: {width: w, height: h}});
  if (strip) files.push({src: strip, name: name + "-filmstrip.png", label: title + " (filmstrip)", tab: "Filmstrip"});
  if (cardSrc) files.push({src: cardSrc, name: name + "-card.png", label: title + " (card)", tab: "Card"});

  function resume() {
    setCompare(false);
    setPanel(null);
    select(undefined);
  }
  return (
    <section data-testid="vfx-filmstrip-preview" data-view-mode={frame ? "frame" : mode} className={styles.review}>
      {!frame ? <StudyPresentation title={title} files={files} card={!cardSrc && card} selected={src} onSelect={select} onPitch={setScreenPitch}/> : <>
        <div style={row}>
          <strong>{title}</strong>
          <button type="button" className={art.zoomActionBtn} onClick={resume}>
            {animation ? "Resume" : "All frames"}
          </button>
        </div>
        <div ref={viewport} style={{overflow: "auto", paddingBlock: 1, background: "#1a1a20",
          display: "grid", gap: 8, gridTemplateColumns: live && beside ? "1fr 1fr" : "1fr"}}>
          <div style={{margin: "auto"}}>
            {live && <div style={{textAlign: "center"}}>Filmstrip · {frame.ms} ms</div>}
            <div ref={crop} style={{overflow: "hidden", position: "relative", width: w * zoom, height: h * zoom}}>
              <img alt={`${title} at ${frame.ms} ms`} src={src}
                style={{display: "block", imageRendering: "pixelated", maxWidth: "none", width: cols * w * zoom,
                  position: "absolute", left: -x * zoom, top: -y * zoom}} />
            </div>
          </div>
          {live && hierarchyJson && <div style={{margin: "auto"}}>
            <div style={{textAlign: "center"}}>WebGL · {frame.ms} ms</div>
            <div ref={player} style={{width: w * zoom, position: "relative"}}>
              <VfxAuthoring hierarchyJson={hierarchyJson} caster={m?.caster} target={m?.target}
                spellCardId={spellCardId} height={h * zoom} simulationTime={frame.ms / 1000} />
            </div>
          </div>}
        </div>
      </>}
      {preview.scriptEvaluation === "not_evaluated" && <div role="alert">This preview did not run the Luau script.</div>}
      {preview.renderer === "cel-strip-fallback" && <div>Source cels only · Unity unavailable</div>}
      <details className={styles.metrics} onToggle={e => { if (!e.currentTarget.open && frame) resume(); }}>
        <summary>Frame details{status && <span>{status}</span>}</summary>
        <div style={row}>
          {hierarchyJson && strip && frames.length > 0 && <button type="button" className={art.zoomActionBtn} aria-pressed={compare}
            data-testid="vfx-compare-unity" onClick={() => {
              if (!compare && panel == null) setPanel(0);
              setCompare(!compare);
            }}>{compare ? "Close Unity" : "Compare in Unity"}</button>}
          {onOpenWebgl && <button type="button" data-testid="multimedia-preview-vfx-btn" className={art.zoomActionBtn}
            onClick={onOpenWebgl}>WebGL</button>}
        </div>
        {compare && frame && !live && <div>Use the battlefield to verify refresh and removal.</div>}
        {strip && frames.length > 0 && <div className={art.zoomScaleGroup} style={{display: "flex", overflowX: "auto"}}>
          {frames.map((f, i) => <button type="button" key={f.ms} aria-pressed={i === panel}
            aria-label={`${f.phase} at ${f.ms} ms`} onClick={() => setPanel(i)}
            style={{flex: "1 0 auto", color: f.clipped ? "#ffab84" : undefined}}>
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
          {!!pitch && mode !== "card" && <span>Pitch {pitch}× in Unity · {Number((pitch * (frame ? zoom * dpr : screenPitch)).toFixed(3))}× on screen</span>}
          {m.effectToActorSizeRatio != null && <span>Footprint {m.effectToActorSizeRatio}× actor</span>}
          {m.peakActiveParticles != null && <span>Peak {m.peakActiveParticles} particles</span>}
          {!!m.visibleFlightFrames && <span>{m.visibleFlightFrames} flight frames</span>}
          {!!m.apparentVelocityPxPerSec && <span>{Math.round(m.apparentVelocityPxPerSec)} px/s</span>}
          {m.afterEndOccupiedPixels != null && <span>{m.afterEndOccupiedPixels} px after end</span>}
        </div>}
        {preview.luauValidation && <div>Luau probes · {summarizeLuauValidation(preview.luauValidation)}</div>}
        {vfxCritique(m?.warnings ?? []).map(hint => <div key={hint} style={{color: "#ffbb91"}}>{hint}</div>)}
      </details>
    </section>
  );
}
