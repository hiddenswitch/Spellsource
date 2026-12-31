import {recordBattlefield} from "../../lib/battlefield-recording";
import {MOTION_FPS} from "../../lib/vfx-time";
import {actionFailure} from "../../lib/workshop-client-error";
import {createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject} from "react";
import {createPortal} from "react-dom";
import {FiDownload} from "@react-icons/all-files/fi/FiDownload";
import {FiPlay} from "@react-icons/all-files/fi/FiPlay";
import {FiPaperclip} from "@react-icons/all-files/fi/FiPaperclip";
import {FiVideo} from "@react-icons/all-files/fi/FiVideo";
import {reviewFrames, reviewPrompt, type CastFrame} from "../../lib/cast-review";
import studio from "./Studio.module.css";

export const AttachCastFrame = createContext<((file:File)=>Promise<void>) | null>(null);

export const CritiqueCast = createContext<((files:File[], prompt:string)=>Promise<void>) | null>(null);

function stillPng(image: HTMLImageElement) {
  const buffer = document.createElement("canvas");
  buffer.width = image.naturalWidth;
  buffer.height = image.naturalHeight;
  const context = buffer.getContext("2d");
  if (!context) throw new Error("Could not prepare the selected frame.");
  context.drawImage(image, 0, 0);
  return buffer.toDataURL("image/png");
}

async function frameFile(frame:CastFrame) {
  const image = new Image();
  image.src = frame.url;
  await image.decode();
  const blob = await (await fetch(stillPng(image))).blob();
  return new File([blob], "battlefield-"+frame.ms+"ms.png", {type:"image/png"});
}

export function EffectReview({
  slot,
  card,
  previous,
  sourceId,
  statusKind,
  onError,
}: {
  slot: RefObject<HTMLDivElement | null>;
  card: string;
  previous: boolean;
  sourceId: number;
  statusKind?: string;
  onError?: (message: string) => void;
}) {
  const critique = useContext(CritiqueCast);
  const [sending,setSending] = useState(false);
  const attach = useContext(AttachCastFrame);
  const [take,setTake] = useState<{frames: CastFrame[]; url: string; host: HTMLElement}>();
  const [png,setPng] = useState<{src: string; url: string}>();
  const display = useRef<HTMLImageElement>(null);
  const [index,setIndex] = useState(0);
  const [recording,setRecording] = useState(false);
  const [count,setCount] = useState(0);
  const [error,setErrorState] = useState("");
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const setError = (message: string) => {
    setErrorState(message);
    onErrorRef.current?.(message);
  };
  useEffect(() => () => {
    onErrorRef.current?.("");
  }, []);
  useLayoutEffect(() => {
    const image = display.current;
    const canvas = take?.host.querySelector("canvas");
    if (!image || !canvas) return;
    // A 645px source in a 322.3125 CSS pixel box loses a row if the browser
    // rounds the image height before applying DPR. Transform its native grid.
    const {width, height} = canvas;
    const fit = () => {
      const box = canvas.getBoundingClientRect();
      image.style.transform = `scale(${box.width / width},${box.height / height})`;
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(canvas);
    return () => resize.disconnect();
  }, [take]);
  useEffect(() => () => {
    if (take) URL.revokeObjectURL(take.url);
  }, [take]);
  useEffect(() => {
    if (!recording) return;
    const canvas = slot.current?.querySelector("canvas");
    const fail = (message: string) => {
      setRecording(false);
      setError(message);
    };
    const host = canvas?.parentElement;
    if (!canvas || !host) return fail("Wait for the battlefield to load before recording.");
    return recordBattlefield(canvas, {
      sourceId, statusKind, progress: setCount, error: fail,
      complete: (frames, animation) => {
        setTake({frames, host, url:URL.createObjectURL(animation)});
        setIndex(0);
        setRecording(false);
      },
    });
  }, [recording,slot,sourceId,statusKind]);
  const frames = take?.frames ?? [];
  const frame = frames[index];
  return <>
    {frame && take && createPortal(<img ref={display} className={studio.castFrame} src={frame.url}
      onLoad={e=>setPng({src:frame.url,url:stillPng(e.currentTarget)})} alt={`Battlefield at ${frame.ms} ms into recording`}/>, take.host)}
    {frame ? <>
      <button type="button" title="Return to live cast" aria-label="Return to live cast" onClick={()=>{setTake(undefined); setPng(undefined);}}><FiPlay/></button>
      <div className={studio.castScrubber}>
        <input type="range" aria-label="Recorded battlefield frame" min={0} max={frames.length-1} value={index}
          aria-valuetext={`${frame.ms} ms`} onChange={e=>setIndex(e.target.valueAsNumber)}/>
        <output>{frame.ms} ms</output>
      </div>
      {attach && <button type="button" title="Attach frame to chat" aria-label="Attach frame to chat" onClick={async ()=>{
        try {
          await attach(await frameFile(frame));
          setError("");
        } catch { setError("Could not attach this frame."); }
      }}><FiPaperclip/></button>}
      {critique && <button type="button" disabled={sending} title="Send up to four recorded frames to chat for critique"
        onClick={async ()=>{
          setSending(true);
          setError("");
          try {
            const selected = reviewFrames(frames,index);
            await critique(await Promise.all(selected.map(frameFile)),reviewPrompt(selected,card,previous,sourceId));
          } catch (error) {
            setError(actionFailure(error, "Could not send this recording."));
          } finally { setSending(false); }
        }}>{sending ? "Sending…" : "Ask for critique"}</button>}
      <div className={studio.castDownloads}>
        <a download={`cast-${frame.ms}ms.png`} href={png?.src === frame.url ? png.url : undefined}
          title="Download selected PNG" aria-label="Download frame"><FiDownload aria-hidden/> PNG</a>
        <a download="battlefield-60fps.webp" href={take?.url} title="Download the full action at 60 fps"
          aria-label="Download WebP"><FiDownload aria-hidden/> WebP</a>
      </div>
    </> : recording ? <button type="button" title="Cancel recording" aria-label="Cancel recording"
      onClick={()=>setRecording(false)}><FiVideo aria-hidden/> {count ? `Recording ${(count/MOTION_FPS).toFixed(1)} s` : "Waiting for action"} · Cancel</button>
      : <button type="button" title="Record a complete action at 60 fps" aria-label="Record battlefield"
        onClick={()=>{setError(""); setCount(0); setRecording(true);}}><FiVideo aria-hidden/></button>}
    {!onError && error && <p role="alert" className={studio.matchActionError}>{error}</p>}
  </>;
}
