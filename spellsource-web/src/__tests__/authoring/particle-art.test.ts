/** @jest-environment node */
import sharp from "sharp";
import {getPrompt, particleLora} from "../../lib/art-prompt";
import {pixelAdapter, type ComfyCatalogue} from "../../lib/comfy-graph";
import {prepareComfyRun} from "../../server/authoring/comfy-tools";
import {finishParticle, particleGuide, particleProof} from "../../server/particle-art";
import fixture from "./fixtures/comfy-catalogue.json";

const catalogue = fixture as unknown as ComfyCatalogue;
const prompt = "Spellsource pixel art, drawn 128x128 px at 8x scale, of a 5x5-pixel jade leaf on a solid fuchsia background.";
const input = {preset: "krea2-pixel-ref" as const, particleSize: 8, prompt, seed: 0, batchSize: 3,
  images: {ref0: "/workspace/artifacts/leaf.png"}};
const api = {positiveText: prompt, negativeText: "", seed: 0, batchSize: 3, particleSize: 8};
const address = "/api/authoring/uploads?owner=93966a35-1ce3-4970-b5da-e12d2603f245&name=" + "a".repeat(64) + "-particle.png";
const sink = jest.fn(async (_bytes: Buffer, _filename: string) => ({artUrl: address, sha256: "a".repeat(64)}));
beforeEach(() => jest.clearAllMocks());

it("uses the same fixed s8 raster and final adapter in the service and Krea presets", () => {
  const {graph} = prepareComfyRun(input, catalogue);
  const direct = getPrompt(api, [{role: "prop", url: "tiny-guide"}]);
  expect(particleLora).toBe("krea2-sprites-s8-vl-mix-final.safetensors");
  expect(pixelAdapter(graph)).toEqual({modelUri: particleLora, scale: 8});
  for (const item of [graph, direct]) {
    expect(item.adapter.inputs.lora_name).toBe(particleLora);
    expect(item.native.inputs).toMatchObject({grid_method: "nominal0", scale: 8, background_source: "border",
      background_hex: "#ff00ff", reject_degenerate: false});
    expect(item.positive.inputs.text).toBe(prompt);
    expect(item.encode.inputs).toEqual({pixels: ["ref0", 0], vae: ["vae", 0]});
    expect(item.latent).toEqual({class_type: "RepeatLatentBatch", inputs: {samples: ["encode", 0], amount: 3}});
    expect((item.sampler ?? item.sample).inputs).toMatchObject({denoise: 0.32, seed: 0, steps: 8, latent_image: ["latent", 0]});
  }
  for (const item of [getPrompt(api), prepareComfyRun({...input, preset: "krea2-pixel", images: undefined}, catalogue).graph]) {
    expect(item.latent.inputs).toEqual({width: 128, height: 128, batch_size: 3});
    expect(item.encode).toBeUndefined();
  }
  const normal = prepareComfyRun({...input, particleSize: undefined}, catalogue).graph;
  expect(normal.positive.inputs.prompt).toBe(prompt);
  expect(normal.positive.class_type).toBe("TextEncodeQwenImageEditPlus");
  expect(normal.latent.inputs.width).toBe(544);
  expect(normal.native.inputs.grid_method).toBe("measured-ppa");
});

it("refuses contradictory sizes, output paths, matte and preset choices before submission", () => {
  const conflicts: Parameters<typeof prepareComfyRun>[0][] = [
    {width: 192}, {height: 544}, {particleSize: 9}, {particleSize: 0}, {backgroundSource: "none"},
    {projection: "iso_2to1"}, {lora: "foreign"}, {cardKey: "card"}, {backgroundHex: "#aaff00"},
    {images: {}}, {images: {ref0: "A1", ref1: "A2"}}, {preset: "flux3-pixel"}, {workflow: {}}, {outputs: []},
  ];
  for (const extra of conflicts) {
    expect(() => prepareComfyRun({...input, ...extra}, catalogue)).toThrow();
  }
  expect(() => getPrompt({...api, width: 192})).toThrow("128x128");
  const green = prepareComfyRun({...input, prompt: "violet shard"}, catalogue).graph;
  expect(green.positive.inputs.text).toContain("highlighter green");
  expect(green.native.inputs.background_hex).toBe("#aaff00");
});

type Dot = [number, number, number?];
function draw(side: number, ...dots: Dot[]) {
  const data = Buffer.alloc(side ** 2 * 4);
  for (const [x, y, alpha = 255] of dots) data.set([38, 205, 194, alpha], 4 * (x + side * y));
  return sharp(data, {raw: {width: side, height: side, channels: 4}}).png().toBuffer();
}

it("embeds a guide at native pitch with one exact 8×8 block per pixel, including odd dimensions", async () => {
  const url = await particleGuide(await draw(5, [0, 0], [4, 4]), 5, "#aaff00");
  const {data, info} = await sharp(Buffer.from(url.split(",")[1], "base64")).raw().toBuffer({resolveWithObject: true});
  expect(info).toMatchObject({width: 128, height: 128, channels: 3});
  const pixel = (x: number, y: number) => data.readUIntBE(3 * (128 * y + x), 3);
  expect([pixel(39, 40), pixel(40, 40), pixel(47, 47), pixel(48, 47), pixel(79, 79), pixel(80, 80)])
    .toEqual([0xaaff00, 0x26cdc2, 0x26cdc2, 0xaaff00, 0x26cdc2, 0xaaff00]);
  for (const bad of [await draw(1), await draw(6, [3, 3]), await draw(128, [1, 1]), await draw(2, [0, 0, 120])]) {
    await expect(particleGuide(bad, 5, "#ff00ff")).rejects.toThrow(/guide/);
  }
});

it("centers only fitting ink on a fixed cell without resizing a single texel", async () => {
  const original = await draw(16, [2, 6], [3, 6], [4, 7]);
  const fit = await finishParticle(original, 3, sink);
  expect(fit).toMatchObject({status: "fit", pixels: 3, colors: 1, inkPx: [3, 2], pngUrl: address,
    workspacePath: "/workspace/uploads/" + address.split("&name=")[1]});
  const saved = sink.mock.calls[0][0];
  expect(await sharp(saved).raw().toBuffer()).toEqual(await sharp(await draw(8, [2, 3], [3, 3], [4, 4])).raw().toBuffer());
  expect((await particleProof([original, original])).info).toMatchObject({width: 280, height: 144});
});

it("never hands a blank, cropped, over-budget, or antialiased sprite to the VFX builder", async () => {
  expect(await finishParticle(await draw(16), 8, sink)).toMatchObject({status: "empty", pixels: 0});
  expect(sink).not.toHaveBeenCalled();
  for (const bad of [await draw(16, [0, 2]), await draw(16, [5, 6, 1]), await draw(16, [1, 2], [9, 4])]) {
    const result = await finishParticle(bad, 8, sink);
    expect(result.status).toBe("redraw");
    expect(result.pngUrl).toBeUndefined();
    expect(sink).toHaveBeenLastCalledWith(bad, "particle-draft.png");
  }
  await expect(finishParticle(await draw(14), 8, sink)).rejects.toThrow("16x16");
});
