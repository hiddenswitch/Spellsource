import {MOTION_FPS} from "./vfx-time";
import type {CastFrame} from "./cast-review";
import {
  encodeLosslessWebpDataUrl,
  ensureLosslessWebpWasmEncoder,
} from "./webp-wasm-encoder";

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

function decodeWebpDataUrlBytes(url: string): Uint8Array | null {
  const prefix = "data:image/webp;base64,";
  if (!url.startsWith(prefix)) return null;
  const raw = atob(url.slice(prefix.length));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; ++i) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** True when `url` is a `data:image/webp;base64,...` containing a genuine lossless VP8L bitstream. */
export function hasLosslessWebpPayload(url: string): boolean {
  const bytes = decodeWebpDataUrlBytes(url);
  if (!bytes || bytes.length < 20) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const size = view.getUint32(offset + 4, true);
    const end = offset + 8 + size + (size & 1);
    if (end > bytes.length) break;
    if (view.getUint32(offset) === 0x5650384c && size >= 5 && bytes[offset + 8] === 0x2f) {
      return true;
    }
    offset = end;
  }
  return false;
}

// A browser may put ICCP and VP8X before the image. ANMF must contain only
// the image subchunk. Require a real lossless bitstream, even at quality 1.
function losslessImage(url: string, width: number, height: number) {
  const bytes = decodeWebpDataUrlBytes(url);
  if (!bytes) throw new Error("Lossless WebP recording is unavailable in this browser.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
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

interface PendingCastFrame extends CastFrame {
  __discarded?: boolean;
}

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
  const frames: PendingCastFrame[] = [];
  let started = false;
  let chars = 0;
  let nextIndex = 0;
  const id = ++nextTake;
  let deadline = 0;
  let cancelled = false;
  let finalized = false;
  let nativeLosslessSupported: boolean | undefined;
  let encodeQueue: Promise<void> = Promise.resolve();
  let wasmEncodeError: Error | null = null;

  const detachCanvas = () => {
    window.clearTimeout(deadline);
    if (canvas.__spellsourceBattlefieldTake?.id === id) delete canvas.__spellsourceBattlefieldTake;
  };
  const failOnce = (message: string) => {
    if (cancelled || finalized) return;
    finalized = true;
    detachCanvas();
    options.error(message);
  };
  const timeout = () => {
    failOnce("Unity stopped sending frames. Wait for the battlefield to load and try again.");
  };

  // The WebGL plug-in calls this once at the end of each fixed Unity step.
  // Native lossless WebP browsers encode inline; Safari/WebKit streams RGBA
  // frames through the same-origin libwebp WASM lossless encoder sequentially.
  const frame = (index: number) => {
    if (canvas.__spellsourceBattlefieldTake?.id !== id || cancelled || finalized) return;
    try {
      if (wasmEncodeError) throw wasmEncodeError;
      if (index !== nextIndex++) throw new Error("Unity skipped a recording frame. Please record again.");
      window.clearTimeout(deadline);
      deadline = window.setTimeout(timeout, 15000);
      const state = window.__spellsourceInspectUnityGameState?.();
      const phase = state?.recordedCastPhase;
      if (!state || !phase) throw new Error("Unity could not report the current action.");
      if (phase === "reset") {
        if (started) {
          detachCanvas();
          const finalWidth = buffer.width;
          const finalHeight = buffer.height;
          frames.forEach((sample, i) => {
            delete sample.__discarded;
            sample.ms = frameTime(i);
          });
          if (nativeLosslessSupported !== false) {
            finalized = true;
            options.complete(frames, animatedBattlefield(frames, finalWidth, finalHeight));
          } else {
            void encodeQueue.then(() => {
              if (cancelled || finalized) return;
              if (wasmEncodeError) {
                failOnce(wasmEncodeError.message);
                return;
              }
              try {
                finalized = true;
                options.complete(frames, animatedBattlefield(frames, finalWidth, finalHeight));
              } catch (err) {
                finalized = false;
                failOnce(err instanceof Error ? err.message : "Could not encode battlefield recording.");
              }
            });
          }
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
      if (!started && state.recordedAutoPlay === false && frames.length >= MANUAL_PREROLL) {
        const dropped = frames.shift()!;
        dropped.__discarded = true;
        chars -= dropped.url.length;
      }
      if (!canvas.width || !canvas.height)
        throw new Error("The battlefield is not ready to record.");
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

      let probedUrl: string | null = null;
      if (nativeLosslessSupported === undefined) {
        const candidateUrl = buffer.toDataURL("image/webp", 1);
        nativeLosslessSupported = hasLosslessWebpPayload(candidateUrl);
        if (nativeLosslessSupported) {
          probedUrl = candidateUrl;
        } else {
          void ensureLosslessWebpWasmEncoder().catch(() => undefined);
        }
      }

      let url = "";
      let capturedPixels: Uint8ClampedArray | null = null;
      const frameWidth = buffer.width;
      const frameHeight = buffer.height;
      if (nativeLosslessSupported) {
        url = probedUrl ?? buffer.toDataURL("image/webp", 1);
        if (!url.startsWith("data:image/webp;")) {
          throw new Error("WebP recording is unavailable in this browser.");
        }
        chars += url.length;
        if (chars > MAX_ENCODED_CHARS)
          throw new Error("This recording is too large. Try a smaller battlefield window.");
      } else {
        if (typeof context.getImageData !== "function") {
          throw new Error("WebP recording is unavailable in this browser.");
        }
        capturedPixels = new Uint8ClampedArray(
          context.getImageData(0, 0, frameWidth, frameHeight).data
        );
      }

      const sample: PendingCastFrame = {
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
      };
      frames.push(sample);

      if (capturedPixels) {
        const rgba = capturedPixels;
        encodeQueue = encodeQueue.then(async () => {
          if (cancelled || finalized || wasmEncodeError || sample.__discarded) return;
          try {
            const encodedUrl = await encodeLosslessWebpDataUrl(rgba, frameWidth, frameHeight);
            if (cancelled || finalized || sample.__discarded) return;
            sample.url = encodedUrl;
            chars += encodedUrl.length;
            if (chars > MAX_ENCODED_CHARS) {
              throw new Error("This recording is too large. Try a smaller battlefield window.");
            }
          } catch (err) {
            wasmEncodeError =
              err instanceof Error ? err : new Error("Could not encode WebP frame.");
            failOnce(wasmEncodeError.message);
          }
        });
      }

      if (started || state.recordedAutoPlay !== false) options.progress(frames.length);
    } catch (error) {
      failOnce(error instanceof Error ? error.message : "Could not record the battlefield.");
    }
  };

  canvas.__spellsourceBattlefieldTake = {id, frame};
  deadline = window.setTimeout(timeout, 15000);
  return () => {
    cancelled = true;
    detachCanvas();
  };
}
