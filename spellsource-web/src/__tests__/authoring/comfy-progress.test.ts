/** @jest-environment node */
import type { ArtProgress } from "../../lib/authoring-chat-stream";
import type { ComfyGraph } from "../../lib/comfy-graph";
import { artProgress, followComfy } from "../../server/comfy-client";

const id = "9b109fab-781c-49a5-9e1d-b0ccb8eecac2";
const graph: ComfyGraph = {
  pick: { class_type: "KSamplerSelect", inputs: {} },
  model: { class_type: "UNETLoader", inputs: {} },
  caption: { class_type: "TextGenerate", inputs: {} },
  sample: { class_type: "SamplerCustomAdvanced", inputs: {} },
  fix: { class_type: "PixelArtFixSprite", inputs: {} },
};
const node = (state: "running" | "finished", value: number, max: number) => ({ state, value, max });
const advance = (ms: number) => (jest as unknown as { advanceTimersByTimeAsync(ms: number): Promise<void> }).advanceTimersByTimeAsync(ms);
const fetchBefore = global.fetch;
beforeEach(() => jest.useFakeTimers());
afterEach(() => { global.fetch = fetchBefore; jest.useRealTimers(); });

it("loads until a sampler counts steps, then draws, then finishes", () => {
  const picked = { pick: node("finished", 1, 1) };
  expect(artProgress(graph, { ...picked, model: node("running", 0, 1) })).toEqual({ stage: "loading" });
  expect(artProgress(graph, { ...picked, caption: node("running", 40, 900) })).toEqual({ stage: "loading" });
  expect(artProgress(graph, { ...picked, sample: node("running", 0, 1) })).toEqual({ stage: "loading" });
  expect(artProgress(graph, { ...picked, sample: node("running", 3, 8) })).toEqual({ stage: "drawing", step: 3, steps: 8 });
  expect(artProgress(graph, { sample: node("finished", 8, 8), fix: node("running", 0, 1) })).toEqual({ stage: "finishing" });
  expect(artProgress(graph, { "sample.0.1": { ...node("running", 2, 8), real_node_id: "sample" } })).toMatchObject({ stage: "drawing" });
});

function stream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
  return {
    body,
    async send(text: string) {
      controller.enqueue(new TextEncoder().encode(text));
      await advance(0);
    },
    close: () => controller.close(),
  };
}
const progress = (nodes: object) => `event: progress_state\ndata: ${JSON.stringify({ prompt_id: id, nodes })}\n\n`;

it("reports each stage once, limits step updates and sends the user's token", async () => {
  const events = stream();
  global.fetch = jest.fn().mockResolvedValue(new Response(events.body));
  const seen: ArtProgress[] = [];
  const stop = followComfy(id, graph, { accessToken: "token", onProgress: update => seen.push(update) });
  await advance(0);
  expect(global.fetch).toHaveBeenCalledWith(expect.stringMatching(`/api/v1/prompts/${id}/events$`),
    expect.objectContaining({ headers: { Authorization: "Bearer token" } }));
  await events.send(": waiting\n\nevent: execution_start\nda");
  await events.send("ta: {}\n\n" + progress({ model: node("running", 0, 1) }));
  for (const value of [1, 2, 3]) await events.send(progress({ sample: node("running", value, 8) }));
  await advance(1100);
  await events.send(progress({ sample: node("running", 4, 8) }));
  await events.send(progress({ sample: node("finished", 8, 8), fix: node("running", 0, 1) }));
  await events.send("event: finished\ndata: {}\n\n");
  expect(seen).toEqual([{ stage: "waiting" }, { stage: "loading" }, { stage: "drawing", step: 1, steps: 8 },
    { stage: "drawing", step: 4, steps: 8 }, { stage: "finishing" }, { stage: "saving" }]);
  stop();
});

it("reconnects after a lost stream and stays quiet once stopped", async () => {
  const first = stream();
  const second = stream();
  global.fetch = jest.fn().mockResolvedValueOnce(new Response(first.body)).mockResolvedValueOnce(new Response(second.body));
  const seen: ArtProgress[] = [];
  const stop = followComfy(id, graph, { onProgress: update => seen.push(update) });
  await advance(0);
  first.close();
  await advance(2000);
  await second.send(progress({ sample: node("running", 2, 8) }));
  expect(seen.at(-1)).toEqual({ stage: "drawing", step: 2, steps: 8 });
  stop();
  await second.send(progress({ fix: node("running", 0, 1), sample: node("finished", 8, 8) }));
  expect(seen.at(-1)).toMatchObject({ stage: "drawing" });
});

it("a server without progress events still shows that the picture is waiting", async () => {
  global.fetch = jest.fn().mockResolvedValue(new Response(null, { status: 404 }));
  const seen: ArtProgress[] = [];
  followComfy(id, graph, { onProgress: update => seen.push(update) });
  await advance(10_000);
  expect(seen).toEqual([{ stage: "waiting" }]);
  expect(global.fetch).toHaveBeenCalledTimes(1);
});
