import {MOTION_FPS} from "./vfx-time";
import type {CastFrame} from "./cast-review";

const MAX_ACTION_FRAMES = 30 * MOTION_FPS;
const MAX_TAKE_FRAMES = 60 * MOTION_FPS; // Matches the Unity recorder's fail-safe.
const MAX_ENCODED_CHARS = 96 * 1024 * 1024;
const MANUAL_PREROLL = MOTION_FPS;
const frameTime = (index: number) => Math.round(index * 1000 / MOTION_FPS);

function uint24(n: number) {
  return Uint8Array.of(n, n >>> 8, n >>> 16);
}

function chunk(name: string, contents: BlobPart[]) {
  const payload = new Blob(contents);
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, payload.size, true);
  return new Blob([name, size, payload, new Uint8Array(payload.size & 1)]);
}

// A browser may put ICCP and VP8X before the image. ANMF must contain only
// the image subchunk. Require a real lossless bitstream, even at quality 1.
function losslessImage(url: string, width: number, height: number) {
  const prefix = "data:image/webp;base64,";
  if (!url.startsWith(prefix)) throw new Error("Lossless WebP recording is unavailable in this browser.");
  const raw = atob(url.slice(prefix.length));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; ++i) bytes[i] = raw.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const size = view.getUint32(offset + 4, true);
    const end = offset + 8 + size + (size & 1);
    if (end > bytes.length) break;
    if (view.getUint32(offset) === 0x5650384c && size >= 5 && bytes[offset + 8] === 0x2f) { // VP8L
      const dimensions = view.getUint32(offset + 9, true);
      if ((dimensions & 0x3fff) + 1 !== width || ((dimensions >>> 14) & 0x3fff) + 1 !== height)
        throw new Error("The battlefield changed size while recording.");
      return {image: bytes.slice(offset, end), alpha: Boolean(dimensions & (1 << 28))};
    }
    offset = end;
  }
  throw new Error("The browser did not encode a lossless WebP frame.");
}

// Store exact full frames with no blending, including where a pixel became
// transparent. Round successive time boundaries so 120 frames last 2000 ms.
export function animatedBattlefield(frames: CastFrame[], width: number, height: number) {
  if (!frames.length || frames.length > MAX_ACTION_FRAMES) throw new Error("Invalid battlefield recording length.");
  let alpha = false;
  const size = [uint24(width - 1), uint24(height - 1)];
  const images = frames.map(({url}, index) => {
    const frame = losslessImage(url, width, height);
    alpha ||= frame.alpha;
    const duration = frameTime(index + 1) - frameTime(index);
    return chunk("ANMF", [new Uint8Array(6), ...size, uint24(duration), Uint8Array.of(2), frame.image]);
  });
  const header = chunk("VP8X", [Uint8Array.of(alpha ? 0x12 : 0x02, 0, 0, 0), ...size]);
  const animation = chunk("ANIM", [new Uint8Array(6)]); // Transparent background, loop forever.
  return chunk("RIFF", ["WEBP", header, animation, ...images]).slice(0, undefined, "image/webp");
}

type TakeCanvas = HTMLCanvasElement & {
  __spellsourceBattlefieldTake?: {id: number; frame: (index: number) => void};
};

let nextTake = 0;

export function recordBattlefield(canvas: TakeCanvas, options: {
  sourceId: number;
  statusKind?: string;
  progress: (frames: number) => void;
  complete: (frames: CastFrame[], animation: Blob) => void;
  error: (message: string) => void;
}) {
  const buffer = document.createElement("canvas");
  const context = buffer.getContext("2d", {willReadFrequently: true});
  if (!context || canvas.__spellsourceBattlefieldTake) {
    options.error("The battlefield is not ready to record.");
    return;
  }

  // Arming mid-cast must not export half a spell. Observe every simulation
  // step, including the reset, instead of polling the game on a wall clock.
  const initial = window.__spellsourceInspectUnityGameState?.();
  const phase = initial?.recordedCastPhase;
  let waitForReset = Boolean(phase && phase !== "idle" && phase !== "reset" &&
    !(initial?.recordedAutoPlay === false && phase === "ready"));
  const frames: CastFrame[] = [];
  let started = false;
  let chars = 0;
  let nextIndex = 0;
  const id = ++nextTake;
  let deadline = 0;
  const stop = () => {
    window.clearTimeout(deadline);
    if (canvas.__spellsourceBattlefieldTake?.id === id) delete canvas.__spellsourceBattlefieldTake;
  };
  const timeout = () => {
    stop();
    options.error("Unity stopped sending frames. Wait for the battlefield to load and try again.");
  };
  // The WebGL plug-in calls this once at the end of each fixed Unity step.
  // Encoding here prevents a backlog of uncompressed frames on slow devices.
  const frame = (index: number) => {
    if (canvas.__spellsourceBattlefieldTake?.id !== id) return;
    try {
      if (index !== nextIndex++) throw new Error("Unity skipped a recording frame. Please record again.");
      window.clearTimeout(deadline);
      deadline = window.setTimeout(timeout, 15000);
      const state = window.__spellsourceInspectUnityGameState?.();
      const phase = state?.recordedCastPhase;
      if (!state || !phase) throw new Error("Unity could not report the current action.");
      if (phase === "reset") {
        if (started) {
          stop();
          frames.forEach((sample, i) => { sample.ms = frameTime(i); });
          options.complete(frames, animatedBattlefield(frames, buffer.width, buffer.height));
        }
        waitForReset = false;
        return;
      }
      if (index + 1 >= MAX_TAKE_FRAMES || frames.length >= MAX_ACTION_FRAMES)
        throw new Error("This action took too long. Record again just before playing.");
      if (waitForReset || phase === "idle") return;
      if (phase !== "ready") {
        if (!state.recordedActionsIssued) throw new Error("The recorded action could not be played.");
        started = true;
      }
      // Manual staging can take many seconds. Retain only the most recent
      // second of aiming and all motion after the player commits the action.
      if (!started && state.recordedAutoPlay === false && frames.length >= MANUAL_PREROLL)
        chars -= frames.shift()!.url.length;
      if (!frames.length) {
        buffer.width = canvas.width;
        buffer.height = canvas.height;
        context.globalCompositeOperation = "copy";
        context.imageSmoothingEnabled = false;
      }
      if (buffer.width !== canvas.width || buffer.height !== canvas.height)
        throw new Error("The battlefield changed size. Record again after resizing.");
      context.drawImage(canvas, 0, 0);
      const status = phase.startsWith("status_") ? state.recordedStatusLifecycle : null;
      const url = buffer.toDataURL("image/webp", 1);
      if (!url.startsWith("data:image/webp;")) throw new Error("WebP recording is unavailable in this browser.");
      chars += url.length;
      if (chars > MAX_ENCODED_CHARS)
        throw new Error("This recording is too large. Try a smaller battlefield window.");
      frames.push({
        ms: 0, // Assigned once the beginning of the manual pre-roll is known.
        url,
        sourceId: state.recordedCastSource ?? state.recordedLaunch?.sourceId ?? options.sourceId,
        target: status?.hostEntityId ?? state.recordedCastTarget,
        targetIds: phase === "ready" ? undefined : state.recordedCastTargets ?? state.recordedLaunch?.targetIds,
        visible: status ? status.activeLoop !== false : state.recordedCastVisible,
        issued: state.recordedActionsIssued,
        completed: state.completedRecordedCasts,
        phase: status?.stage ?? phase,
        targetDisappeared: phase !== "ready" && state.recordedTargetDisappeared,
        statusKind: status?.statusKind ?? options.statusKind,
        stacks: status?.stacks,
        providers: status?.providers,
        hostSlot: status?.hostSlotIndex,
        hostSilhouette: status?.hostSpriteName,
        rendered: state.recordedRenderSample ?? undefined,
      });
      if (started || state.recordedAutoPlay !== false) options.progress(frames.length);
    } catch (error) {
      stop();
      options.error(error instanceof Error ? error.message : "Could not record the battlefield.");
    }
  };

  canvas.__spellsourceBattlefieldTake = {id, frame};
  deadline = window.setTimeout(timeout, 15000);
  return stop;
}
