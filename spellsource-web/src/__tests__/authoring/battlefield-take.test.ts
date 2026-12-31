import sharp from "sharp";
import {reviewFrames} from "../../lib/cast-review";
import {recordBattlefield} from "../../lib/battlefield-recording";
import type {UnityInternalGameState} from "../../components/authoring/UnityBridgeController";

async function setup(autoPlay: boolean, initial: string) {
  const canvas: Parameters<typeof recordBattlefield>[0] = document.createElement("canvas");
  canvas.width = 2;
  canvas.height = 1;
  const image = await sharp({create: {width: 2, height: 1, channels: 3, background: "#334488"}})
    .webp({lossless: true}).toBuffer();
  const still = "data:image/webp;base64," + image.toString("base64");
  const drawImage = jest.fn();
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({drawImage} as unknown as ReturnType<HTMLCanvasElement["getContext"]>);
  jest.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(still);
  const state = {recordedAutoPlay: autoPlay, recordedCastPhase: initial, recordedActionsIssued: 0};
  window.__spellsourceInspectUnityGameState = () => state as UnityInternalGameState;
  const options = {sourceId: 9, complete: jest.fn(), error: jest.fn(), progress: jest.fn()};
  const cancel = recordBattlefield(canvas, options)!;
  const take = canvas.__spellsourceBattlefieldTake!;
  let index = 0;
  const emit = (phase: string, length: number, issued: number) => {
    state.recordedCastPhase = phase;
    state.recordedActionsIssued = issued;
    for (let i = 0; i < length; ++i) take.frame(index++);
  };
  return {canvas, cancel, emit, take, options, drawImage};
}

afterEach(() => {
  delete window.__spellsourceInspectUnityGameState;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test("auto-play discards the partial cast and includes every step of the next long action until reset", async () => {
  const {canvas, emit, options, drawImage} = await setup(true, "flight");
  emit("flight", 4, 1);
  emit("impact", 17, 1);
  emit("reset", 1, 1);
  expect(drawImage).not.toHaveBeenCalled();
  emit("ready", 95, 1);
  emit("cast", 20, 2);
  emit("flight", 55, 2);
  emit("impact", 98, 2);
  expect(options.complete).not.toHaveBeenCalled();
  emit("reset", 3, 2);
  expect(options.error).not.toHaveBeenCalled();
  expect(options.complete).toHaveBeenCalledTimes(1);
  const [frames, animation] = options.complete.mock.calls[0];
  expect(frames).toHaveLength(268);
  expect(frames[0]).toMatchObject({phase: "ready", ms: 0});
  expect(frames.at(-1)).toMatchObject({phase: "impact", ms: 4450});
  expect(animation.type).toBe("image/webp");
  expect(canvas.__spellsourceBattlefieldTake).toBeUndefined();
});

test("manual mode bounds the aiming pre-roll and keeps the entire attack", async () => {
  const {emit, options} = await setup(false, "ready");
  emit("ready", 291, 0);
  emit("attack", 147, 1);
  emit("reset", 1, 1);
  const [frames] = options.complete.mock.calls[0];
  expect(frames).toHaveLength(60 + 147);
  expect(frames[60]).toMatchObject({phase: "attack", ms: 1000});
  expect(frames.at(-1)).toMatchObject({phase: "attack", ms: 3433});
  // Last 21 frames are the post-hit hold. Choosing either endpoint of the
  // recording must still provide three samples from the attack in motion.
  for (const held of frames.slice(-21)) held.completed = 1;
  for (const selected of [0, frames.length - 1]) {
    const review = reviewFrames(frames, selected);
    expect(review).toContain(frames[selected]);
    expect(review.filter(frame => frame.phase === "attack" && !frame.completed)).toHaveLength(3);
  }
});

test("cancel, stale callbacks, missing steps and stalled Unity all release the canvas", async () => {
  jest.useFakeTimers();
  const {canvas, cancel, take, options} = await setup(false, "ready");
  cancel();
  const next = recordBattlefield(canvas, options);
  expect(canvas.__spellsourceBattlefieldTake?.id).not.toBe(take.id);
  take.frame(0);
  cancel();
  expect(options.error).not.toHaveBeenCalled();
  canvas.__spellsourceBattlefieldTake!.frame(1);
  expect(options.error).toHaveBeenCalledWith(expect.stringContaining("skipped"));
  expect(canvas.__spellsourceBattlefieldTake).toBeUndefined();
  next?.();
  recordBattlefield(canvas, options);
  jest.advanceTimersByTime(15001);
  expect(options.error).toHaveBeenCalledWith(expect.stringContaining("stopped sending"));
  expect(canvas.__spellsourceBattlefieldTake).toBeUndefined();
  expect(options.complete).not.toHaveBeenCalled();
});

test.each([
  ["Safari PNG toDataURL fallback", async () => "data:image/png;base64,iVBORw0KGgo="],
  [
    "lossy VP8 WebP toDataURL fallback",
    async () => {
      const lossy = await sharp({
        create: {width: 2, height: 1, channels: 3, background: "#334488"},
      })
        .webp({lossless: false, quality: 70})
        .toBuffer();
      return "data:image/webp;base64," + lossy.toString("base64");
    },
  ],
])(
  "encodes bit-exact lossless VP8L frames via WASM when browser has %s",
  async (_label, buildFallbackUrl) => {
    const canvas: Parameters<typeof recordBattlefield>[0] = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 1;
    const fallbackUrl = await buildFallbackUrl();

    const expectedPixels: Buffer[] = [];
    let readStep = 0;
    const drawImage = jest.fn();
    const getImageData = jest.fn((_x: number, _y: number, w: number, h: number) => {
      expect(w).toBe(2);
      expect(h).toBe(1);
      const step = readStep++;
      // Alternate opaque and transparent pixels to verify exact RGBA preservation (`exact: 1`)
      const data = new Uint8ClampedArray([
        (step * 29) & 0xff,
        180,
        242,
        255,
        ...(step % 2 === 0 ? [0, 0, 0, 0] : [14, 52, 99, 255]),
      ]);
      expectedPixels.push(Buffer.from(data));
      return {data, width: w, height: h};
    });

    jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({drawImage, getImageData} as unknown as ReturnType<
        HTMLCanvasElement["getContext"]
      >);
    jest.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(fallbackUrl);

    const state = {recordedAutoPlay: false, recordedCastPhase: "ready", recordedActionsIssued: 0};
    window.__spellsourceInspectUnityGameState = () => state as UnityInternalGameState;

    let completedPayload: [any[], Blob] | null = null;
    const completePromise = new Promise<[any[], Blob]>((resolve, reject) => {
      const options = {
        sourceId: 9,
        progress: jest.fn(),
        complete: (frames: any[], animation: Blob) => {
          completedPayload = [frames, animation];
          resolve([frames, animation]);
        },
        error: (msg: string) => reject(new Error(msg)),
      };
      recordBattlefield(canvas, options);
    });

    const take = canvas.__spellsourceBattlefieldTake!;
    let index = 0;
    const emit = (phase: string, count: number, issued: number) => {
      state.recordedCastPhase = phase;
      state.recordedActionsIssued = issued;
      for (let i = 0; i < count; i++) take.frame(index++);
    };

    // Emit 65 manual pre-roll frames (5 discarded, 60 retained) + 4 cast frames + reset
    emit("ready", 65, 0);
    emit("cast", 4, 1);
    emit("reset", 1, 1);

    const [frames, animation] = await completePromise;
    expect(completedPayload).not.toBeNull();
    expect(frames).toHaveLength(64);
    expect(animation.type).toBe("image/webp");
    expect(canvas.__spellsourceBattlefieldTake).toBeUndefined();

    // Decode the animated WebP with sharp and verify every retained frame is bit-exact!
    const retainPixels = expectedPixels.slice(5);
    expect(retainPixels).toHaveLength(64);
    const animBytes = await new Promise<Buffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(Buffer.from(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
      reader.readAsArrayBuffer(animation);
    });
    const decoded = sharp(animBytes, {animated: true});
    const meta = await decoded.metadata();
    expect(meta).toMatchObject({
      format: "webp",
      width: 2,
      pageHeight: 1,
      pages: 64,
      loop: 0,
    });
    expect(await decoded.raw().toBuffer()).toEqual(Buffer.concat(retainPixels));
  }
);
