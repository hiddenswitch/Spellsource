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
