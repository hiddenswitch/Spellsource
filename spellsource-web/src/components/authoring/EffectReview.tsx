import {createContext, useContext, useEffect, useState, type RefObject} from "react";
import {FiCamera} from "@react-icons/all-files/fi/FiCamera";
import {FiDownload} from "@react-icons/all-files/fi/FiDownload";
import {FiPlay} from "@react-icons/all-files/fi/FiPlay";
import {FiPaperclip} from "@react-icons/all-files/fi/FiPaperclip";
import studio from "./Studio.module.css";

export const AttachCastFrame = createContext<((file:File)=>Promise<void>) | null>(null);

type Frame = {url:string; ms:number};

export function EffectReview({slot}: {slot:RefObject<HTMLDivElement | null>}) {
  const attach = useContext(AttachCastFrame);
  const [frames,setFrames] = useState<Frame[]>([]);
  const [index,setIndex] = useState(0);
  const [recording,setRecording] = useState(false);
  const [error,setError] = useState("");
  useEffect(() => {
    if (!recording) return;
    const canvas = slot.current?.querySelector("canvas");
    if (!canvas?.captureStream) {
      setError("The battlefield cannot be recorded in this browser.");
      setRecording(false);
      return;
    }
    const video = document.createElement("video");
    const buffer = document.createElement("canvas");
    const context = buffer.getContext("2d")!;
    const samples:Frame[] = [];
    let stopped = false;
    let stream:MediaStream | undefined;
    let start = 0;
    let timer = 0;
    const fail = () => {
      if (stopped) return;
      setRecording(false);
      setError("No battlefield frames were captured. Wait for the cast and try again.");
    };
    const sample = () => {
      if (stopped) return;
      try {
        if (video.readyState >= 2) {
          if (!start) {
            start = performance.now();
            buffer.width = video.videoWidth;
            buffer.height = video.videoHeight;
          }
          context.drawImage(video,0,0);
          const ms = Math.round(performance.now()-start);
          samples.push({ms,url:buffer.toDataURL("image/png")});
          if (samples.length === 20 || ms >= 2000) {
            setFrames(samples);
            setIndex(0);
            setRecording(false);
            return;
          }
        }
        timer = window.setTimeout(sample,100);
      } catch { fail(); }
    };
    const deadline = window.setTimeout(fail,6000);
    try {
      stream = canvas.captureStream(10);
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      void video.play().then(sample,fail);
    } catch { fail(); }
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      stream?.getTracks().forEach(track=>track.stop());
      video.srcObject = null;
    };
  }, [recording,slot]);
  const frame = frames[index];
  return <>
    {frame && <img className={studio.castFrame} src={frame.url} alt={`Battlefield at ${frame.ms} ms into recording`}/>}
    {frame ? <>
      <button type="button" title="Return to live cast" aria-label="Return to live cast" onClick={()=>setFrames([])}><FiPlay/></button>
      <input type="range" aria-label="Recorded battlefield frame" min={0} max={frames.length-1} value={index}
        onChange={e=>setIndex(e.target.valueAsNumber)}/>
      <output>{frame.ms} ms</output>
      {attach && <button type="button" title="Attach frame to chat" aria-label="Attach frame to chat" onClick={async ()=>{
        try {
          const blob = await (await fetch(frame.url)).blob();
          await attach(new File([blob], `battlefield-${frame.ms}ms.png`, {type:"image/png"}));
          setError("");
        } catch { setError("Could not attach this frame."); }
      }}><FiPaperclip/></button>}
      <a download={`cast-${frame.ms}ms.png`} href={frame.url} aria-label="Download frame"><FiDownload/></a>
    </> : <button type="button" title="Record two seconds of the battlefield" aria-label="Record battlefield"
      disabled={recording} onClick={()=>{setError(""); setRecording(true);}}><FiCamera/>{recording && "Recording…"}</button>}
    {error && <span role="alert">{error}</span>}
  </>;
}
