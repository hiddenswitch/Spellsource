import {CEL_FPS, MOTION_FPS} from "../../lib/vfx-time";
import {actionFailure} from "../../lib/workshop-client-error";
import {createContext, useContext, useEffect, useState, type RefObject} from "react";
import {FiDownload} from "@react-icons/all-files/fi/FiDownload";
import {FiPlay} from "@react-icons/all-files/fi/FiPlay";
import {FiPaperclip} from "@react-icons/all-files/fi/FiPaperclip";
import {FiVideo} from "@react-icons/all-files/fi/FiVideo";
import {reviewFrames, reviewPrompt, type CastFrame} from "../../lib/cast-review";
import studio from "./Studio.module.css";

export const AttachCastFrame = createContext<((file:File)=>Promise<void>) | null>(null);

export const CritiqueCast = createContext<((files:File[], prompt:string)=>Promise<void>) | null>(null);

async function frameFile(frame:CastFrame) {
  const blob = await (await fetch(frame.url)).blob();
  return new File([blob], "battlefield-"+frame.ms+"ms.png", {type:"image/png"});
}

export function EffectReview({
  slot,
  card,
  previous,
  sourceId,
  statusKind,
}: {
  slot: RefObject<HTMLDivElement | null>;
  card: string;
  previous: boolean;
  sourceId: number;
  statusKind?: string;
}) {
  const critique = useContext(CritiqueCast);
  const [sending,setSending] = useState(false);
  const attach = useContext(AttachCastFrame);
  const [frames,setFrames] = useState<CastFrame[]>([]);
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
    const samples:CastFrame[] = [];
    let stopped = false;
    let stream:MediaStream | undefined;
    let start = 0;
    let timer = 0;
    let lastCel = -1;
    const videoClock = typeof video.requestVideoFrameCallback === "function";
    const schedule = () => {
      timer = videoClock ? video.requestVideoFrameCallback(sample) : requestAnimationFrame(sample);
    };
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
          // Capture motion at display rate. Keep one PNG per authored cel,
          // sampled against elapsed time so slow frames cannot stretch a cast.
          const elapsed = performance.now() - start;
          const cel = Math.floor(elapsed * CEL_FPS / 1000);
          if (cel === lastCel) return schedule();
          lastCel = cel;
          context.drawImage(video,0,0);
          const ms = Math.round(elapsed);
          const state = window.__spellsourceInspectUnityGameState?.();
          const status = state?.recordedStatusLifecycle;
          samples.push({
            ms,
            url: buffer.toDataURL("image/png"),
            sourceId: state?.recordedCastSource ?? state?.recordedLaunch?.sourceId ?? sourceId,
            target: status?.hostEntityId ?? state?.recordedCastTarget,
            targetIds: state?.recordedCastTargets ?? state?.recordedLaunch?.targetIds,
            visible: status ? status.activeLoop !== false : state?.recordedCastVisible,
            completed: state?.completedRecordedCasts,
            phase: status?.stage ?? state?.recordedCastPhase,
            targetDisappeared: state?.recordedTargetDisappeared,
            statusKind: status?.statusKind ?? statusKind,
            stacks: status?.stacks,
            providers: status?.providers,
            hostSlot: status?.hostSlotIndex,
            hostSilhouette: status?.hostSpriteName,
            rendered: state?.recordedRenderSample ?? undefined,
          });
          if (samples.length === 2 * CEL_FPS || ms >= 2000) {
            setFrames(samples);
            setIndex(0);
            setRecording(false);
            return;
          }
        }
        schedule();
      } catch { fail(); }
    };
    const deadline = window.setTimeout(fail,6000);
    try {
      stream = canvas.captureStream(MOTION_FPS);
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      void video.play().then(() => { if (!stopped) schedule(); },fail);
    } catch { fail(); }
    return () => {
      stopped = true;
      if (videoClock) video.cancelVideoFrameCallback(timer);
      else cancelAnimationFrame(timer);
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
      <a download={`cast-${frame.ms}ms.png`} href={frame.url} aria-label="Download frame"><FiDownload/></a>
    </> : <button type="button" title="Record two seconds of the battlefield" aria-label="Record battlefield"
      disabled={recording} onClick={()=>{setError(""); setRecording(true);}}><FiVideo aria-hidden/>{recording && "Recording…"}</button>}
    {error && <p role="alert" style={{ flexBasis: "100%", width: "100%", margin: "6px 0 0", color: "#ffbcc5" }}>{error}</p>}
  </>;
}
