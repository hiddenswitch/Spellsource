import React, {useEffect, useLayoutEffect, useRef, useState} from "react";
import {FiDownload} from "@react-icons/all-files/fi/FiDownload";
import {FiMaximize2} from "@react-icons/all-files/fi/FiMaximize2";
import {FiPackage} from "@react-icons/all-files/fi/FiPackage";
import {FiPause} from "@react-icons/all-files/fi/FiPause";
import {FiPlay} from "@react-icons/all-files/fi/FiPlay";
import {FiSkipBack} from "@react-icons/all-files/fi/FiSkipBack";
import {FiSkipForward} from "@react-icons/all-files/fi/FiSkipForward";
import {FiSquare} from "@react-icons/all-files/fi/FiSquare";
import {ArtworkInspector, type ArtZoom} from "./ArtworkInspector";
import art from "./ArtworkReply.module.css";
import {closeSequence, decodeStudy, filmstripLayout, frameAt, studyLabel, studyOrder, studyScale, studyTitle, type StudyFile, type StudySequence} from "./study-playback";
import styles from "./StudyPresentation.module.css";

export type {StudyFile} from "./study-playback";

type Playback = {mode: "loading" | "native" | "error"} | {mode: "decoded"; sequence: StudySequence};

function usePlayback(file: StudyFile, active: boolean, attempt: number): Playback {
  const [player, setPlayer] = useState<Playback>({mode: "loading"});
  useEffect(() => {
    setPlayer({mode: "loading"});
    if (!active) return;
    const abort = new AbortController();
    let frames: StudySequence | null = null;
    decodeStudy(file, abort.signal).then(sequence => {
      if (abort.signal.aborted) {
        if (sequence) closeSequence(sequence);
        return;
      }
      frames = sequence;
      setPlayer(sequence ? {mode: "decoded", sequence} : {mode: "native"});
    }, () => {
      if (!abort.signal.aborted) setPlayer({mode: "error"});
    });
    return () => {
      abort.abort();
      if (frames) closeSequence(frames);
    };
  }, [active, file.src, attempt]);
  return player;
}

function useVisible(root: React.RefObject<HTMLElement | null>) {
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = root.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {rootMargin: "120px"});
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  return visible;
}

function download(file: StudyFile) {
  const link = document.createElement("a");
  link.href = file.src;
  link.download = file.name;
  link.click();
}

interface PlayerProps {
  file: StudyFile;
  title?: string;
  toolbar: React.ReactNode;
  onPitch?: (pitch: number) => void;
}

function StudyPlayer({file, title, toolbar, onPitch}: PlayerProps) {
  const root = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const inspect = useRef<HTMLButtonElement>(null);
  const visible = useVisible(root);
  const [expanded, setExpanded] = useState(false);
  const [attempt, retry] = useState(0);
  const player = usePlayback(file, visible || expanded, attempt);
  const sequence = player.mode === "decoded" ? player.sequence : undefined;
  const [sheet, setSheet] = useState(false);
  const [playing, setPlaying] = useState(() => !globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const [speed, setSpeed] = useState(1);
  const [frame, setFrame] = useState(0);
  // Reserve the renderer's actual footprint before the first intersection.
  // Standalone Unity exports have a standard panel but no tool metadata.
  const animationSize = file.animationSize ?? (file.name === "effect-preview.webp" ? {width: 256, height: 192} : undefined);
  const [nativeSize, setNativeSize] = useState(animationSize ?? {width: 0, height: 0});
  const [nativeError, setNativeError] = useState(false);
  const [zoom, setZoom] = useState<ArtZoom>("fit");
  const [layout, setLayout] = useState({available: 0, height: 0, dpr: 1});
  const strip = sequence?.strip;
  const original = sequence ?? nativeSize;
  const panels = sequence && filmstripLayout(file, sequence.width, sequence.height, layout.available * layout.dpr);
  const width = strip && !sheet ? 8 : panels?.width ?? original.width;
  const height = panels?.height ?? original.height;
  const fit = width ? studyScale(width, height, layout.available, layout.height, layout.dpr, expanded ? 64 : 24) : 1;
  const pitch = zoom === "fit" ? fit : Math.round(zoom * layout.dpr);
  const scale = pitch / layout.dpr;
  useEffect(() => { onPitch?.(pitch); }, [onPitch, pitch]);
  const size = width && height ? {width: width * scale, height: height * scale} : undefined;
  const ends = sequence?.ends;
  const count = ends?.length ?? 0;
  const index = frame % (count || 1);
  const activeFrame = useRef(0);
  const error = nativeError || player.mode === "error";
  const nativeAnimation = player.mode === "native" && (studyLabel(file) === "Animation" || studyLabel(file) === "Fragments");
  const [reserved, reserve] = useState(0);
  const label = title || studyTitle(file);

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const fitStage = () => {
      const available = el.clientWidth;
      const height = expanded ? Math.max(112, window.innerHeight * .9 - 164) :
        Math.min(420, Math.max(208, window.innerHeight - 235));
      const dpr = window.devicePixelRatio || 1;
      setLayout(prev => prev.available === available && prev.height === height && prev.dpr === dpr
        ? prev : {available, height, dpr});
    };
    fitStage();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fitStage);
    observer?.observe(el);
    window.addEventListener("resize", fitStage);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fitStage);
    };
  }, [expanded]);

  useLayoutEffect(() => {
    // Keep long threads stationary when offscreen video frames are released or the inspector opens.
    if (!expanded && player.mode !== "loading" && width && root.current) reserve(root.current.getBoundingClientRect().height);
  }, [expanded, width, height, scale, count, sheet, player.mode]);

  useLayoutEffect(() => {
    const surface = canvas.current;
    if (!surface || !sequence || error) return;
    const ctx = surface.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, width, height);
    if (panels) {
      for (let i = 0; i < panels.count; i++) {
        ctx.drawImage(sequence.frames[0], i % panels.across * 256, Math.floor(i / panels.across) * 208,
          256, 208, i % panels.columns * 256, Math.floor(i / panels.columns) * 208, 256, 208);
      }
    } else {
      ctx.drawImage(sequence.frames[strip ? 0 : index], strip && !sheet ? index * width : 0, 0,
        width, height, 0, 0, width, height);
    }
    activeFrame.current = index;
  }, [sequence, expanded, sheet, index, width, height, strip, error, panels?.columns]);

  useEffect(() => {
    if (!playing || sheet || !ends || ends.length < 2) return;
    const start = performance.now();
    const offset = ends[activeFrame.current - 1] || 0;
    let request = 0;
    const step = (now: number) => {
      setFrame(frameAt(ends, offset + Math.max(0, now - start) * speed));
      request = requestAnimationFrame(step);
    };
    request = requestAnimationFrame(step);
    return () => cancelAnimationFrame(request);
  }, [ends, playing, speed, sheet]);

  function seek(n: number) {
    setPlaying(false);
    setFrame((n + count) % count);
  }

  const show = () => { setZoom("fit"); setExpanded(true); };
  const close = () => {
    setExpanded(false);
    setZoom("fit");
    requestAnimationFrame(() => inspect.current?.focus({preventScroll: true}));
  };
  // Keep a physical pixel on a device-pixel boundary even at fractional browser zoom.
  useLayoutEffect(() => {
    const surface = viewport.current?.querySelector<HTMLElement>("canvas:not([hidden]), img:not([hidden])");
    if (!surface) return;
    surface.style.left = surface.style.top = "0px";
    const {left, top} = surface.getBoundingClientRect();
    const {dpr} = layout;
    surface.style.left = (Math.round(left * dpr) / dpr - left) + "px";
    surface.style.top = (Math.round(top * dpr) / dpr - top) + "px";
  }, [layout, width, height, expanded, scale, nativeAnimation, playing]);

  const image = sequence ? <canvas ref={canvas} aria-label={file.label || file.name} role="img" width={width} height={height} style={size}/> :
    player.mode === "native" ? <>
      <img alt={file.label || file.name} src={file.src} style={size} hidden={nativeAnimation && !playing}
        onLoad={e => {
          const img = e.currentTarget;
          setNativeSize({width: img.naturalWidth, height: img.naturalHeight});
          // A browser without ImageDecoder can still show the default frame when motion is off.
          const still = canvas.current;
          if (still) {
            const ratio = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
            still.width = Math.ceil(img.naturalWidth * ratio);
            still.height = Math.ceil(img.naturalHeight * ratio);
            still.getContext("2d")?.drawImage(img, 0, 0, still.width, still.height);
          }
        }} onError={() => setNativeError(true)}/>
      {nativeAnimation && <canvas ref={canvas} hidden={playing} style={size} role="img" aria-label={label}/>}
    </> : null;
  const loadingAnimation = player.mode === "loading" && !!animationSize;
  const stage = <div className={`${art.zoomStage} ${styles.stage}`} ref={viewport}
    style={{maxHeight: layout.height || 240, height: loadingAnimation ? size?.height : undefined}}>
    {error ? <div role="alert" className={styles.notice}>Preview unavailable
      <button type="button" className={art.zoomActionBtn} onClick={() => {setNativeError(false); retry(attempt + 1);}}>Retry</button>
    </div> : !image ? <span className={styles.notice} role="status">Loading preview…</span> : expanded ? image :
      <button type="button" className={art.imageToggle} aria-label={`Inspect ${label}`} onClick={show}>{image}</button>}
  </div>;

  const animated = !sheet && count > 1;
  const playLabel = !playing ? "Play" : nativeAnimation ? "Stop" : "Pause";
  const transport = !error && (animated || nativeAnimation || strip || loadingAnimation) && <div className={styles.transport}>
    {(animated || nativeAnimation) && <div className={art.replyPager}>
      {animated && <button type="button" className={art.pagerBtn} title="Previous frame" aria-label="Previous frame" onClick={() => seek(index - 1)}><FiSkipBack/></button>}
      <button type="button" className={art.pagerBtn} title={playLabel} aria-label={playLabel} onClick={() => setPlaying(!playing)}>
        {!playing ? <FiPlay/> : nativeAnimation ? <FiSquare/> : <FiPause/>}
      </button>
      {animated && <button type="button" className={art.pagerBtn} title="Next frame" aria-label="Next frame" onClick={() => seek(index + 1)}><FiSkipForward/></button>}
    </div>}
    {animated && <>
      <input type="range" aria-label="Frame" style={{"--progress": (index / (count - 1) * 100) + "%"} as React.CSSProperties} min={0} max={count - 1} value={index} aria-valuetext={`Frame ${index + 1} of ${count}`}
        onPointerDown={() => setPlaying(false)} onChange={e => seek(e.currentTarget.valueAsNumber)} />
      <span className={art.pagerLabel}>{index + 1} / {count}</span>
      <button type="button" className={art.zoomIconBtn} title="Playback speed" aria-label={`Playback speed ${speed}×`}
        onClick={() => setSpeed(speed === 1 ? 0.5 : speed === 0.5 ? 0.25 : 1)}>{speed === 0.5 ? "½" : speed === 0.25 ? "¼" : "1"}×</button>
    </>}
    {strip && <button type="button" className={art.zoomActionBtn} onClick={() => {setZoom("fit"); setSheet(!sheet);}}>
      {sheet ? "Animate" : "Sheet"}
    </button>}
  </div>;

  return <div ref={root} className={styles.host} style={expanded || player.mode === "loading" ? {minHeight: reserved} : undefined}>
    <section className={styles.player} aria-label={title || "Artwork preview"} data-testid="study-presentation">
      <div className={styles.header}>
        {toolbar}
        <div className={styles.tools}>
          <a className={art.zoomIconBtn} title={"Download " + file.name} aria-label={"Download " + file.name} href={file.src} download={file.name}><FiDownload/></a>
          <button type="button" className={art.zoomIconBtn} aria-label="Enlarge preview" title="Enlarge preview" ref={inspect} onClick={show}><FiMaximize2/></button>
        </div>
      </div>
      {expanded ? <ArtworkInspector title={label} size={original} zoom={zoom} onZoom={setZoom}
        onClose={close} onDownload={() => download(file)} footer={transport}>{stage}</ArtworkInspector> : <>{stage}{transport}</>}
    </section>
  </div>;
}

export function StudyPresentation({files, title, selected, onSelect, onPitch, card}: {
  card?: React.ReactNode;
  onPitch?: (pitch: number) => void;
  files: StudyFile[]; title?: string; selected?: string; onSelect?: (src: string) => void;
}) {
  const [choice, select] = useState("");
  const [showCard, setShowCard] = useState(false);
  const ordered = [...files].sort((a, b) => studyOrder(a) - studyOrder(b));
  const choices = ordered.filter(item => !item.name.endsWith(".zip"));
  const archives = ordered.filter(item => item.name.endsWith(".zip"));
  const file = choices.find(item => item.src === (selected ?? choice)) ?? choices[0];
  if (!file) return null;
  const toolbar = <>
    {title && <span className={art.zoomMeta}><strong>{title}</strong></span>}
    {choices.length > 1 || card ? <div className={`${art.zoomScaleGroup} ${styles.tabs}`} role="group" aria-label="Preview files">
      {choices.map(item => {
        const label = studyLabel(item);
        const duplicate = choices.some(x => x !== item && studyLabel(x) === label);
        const caption = duplicate ? item.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ") : label;
        return <button type="button" key={item.src} title={studyTitle(item)} aria-pressed={!showCard && item.src === file.src}
          data-testid={onSelect && item.src !== file.src && label !== "Card" ? "vfx-preview-toggle" : undefined}
          onClick={() => {setShowCard(false); (onSelect ?? select)(item.src);}}>{caption}</button>;
      })}
      {card && <button type="button" aria-pressed={showCard} onClick={() => setShowCard(true)}>Card</button>}
    </div> : !title && <span className={art.zoomMeta}><strong>{studyLabel(file)}</strong></span>}
    {archives.map(item => <a key={item.src} className={art.zoomActionBtn} href={item.src} download={item.name} title={item.label || item.name} aria-label={"Download " + item.name}>
      <FiPackage/> <span>{archives.length === 1 ? "Source" : item.name}</span></a>)}
  </>;
  if (card && showCard) return <div className={styles.host}>
    <section className={styles.player} aria-label={title} data-testid="study-presentation">
      <div className={styles.header}>{toolbar}</div>
      {card}
    </section>
  </div>;
  return <StudyPlayer key={file.src} file={file} title={title} onPitch={onPitch} toolbar={toolbar}/>;
}
