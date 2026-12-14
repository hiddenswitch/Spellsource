/** @jest-environment node */
import fs from "node:fs";
import sharp from "sharp";
import type { ArtProgress } from "../../lib/authoring-chat-stream";
import type { ComfyGraph, ComfyOutput } from "../../lib/comfy-graph";
import { comfyCatalogue } from "../../server/comfy-client";
import { comfyReference, inspectComfy, prepareComfyRun, runComfyGraph } from "../../server/authoring/comfy-tools";

// Set COMFY_URL to a ComfyUI with the workshop models and COMFY_LIVE_OUT to a folder for the pictures.
const out = process.env.COMFY_LIVE_OUT;
const live = out ? it : it.skip;

async function run(name: string, workflow: ComfyGraph, outputs: ComfyOutput[], images: Record<string, string> = {}) {
  const { graph } = prepareComfyRun({ brief: name, workflow, outputs, images }, await comfyCatalogue());
  const progress: ArtProgress[] = [];
  const result = await runComfyGraph(graph, images, outputs, { onProgress: update => progress.push(update) });
  fs.writeFileSync(`${out}/${name}-progress.json`, JSON.stringify(progress));
  const stages = progress.map(update => update.stage).filter((stage, index, all) => stage !== all[index - 1]);
  expect(stages).toEqual(expect.arrayContaining(["waiting", "loading", "drawing", "saving"]));
  result.pictures.forEach((picture, index) => fs.writeFileSync(`${out}/${name}-${index}.png`, picture.bytes));
  return result;
}
const starter = async (workflow: "flux3-pixel" | "krea2-pixel" | "moss_image-s16-c1024" | "fibo2-s16-c1024" | "ideogram-4" | "ideogram-4.6" | "ideogram-4.6-edit") =>
  inspectComfy(await comfyCatalogue(), { workflow }) as unknown as { workflow: ComfyGraph; outputs: ComfyOutput[]; unavailable?: string[] };

live.each(["krea2-pixel", "moss_image-s16-c1024", "fibo2-s16-c1024"] as const)("%s renders a native sprite", async name => {
  const { workflow, outputs, unavailable } = await starter(name);
  expect(unavailable).toBeUndefined();
  const result = await run(name, workflow, outputs);
  expect(result.pictures[0]).toMatchObject({kind: "pixel_art", width: 64, height: 64});
}, 5400000);

live("a starter sprite comes back at native size with its background removed", async () => {
  const { workflow, outputs, unavailable } = await starter("flux3-pixel");
  expect(unavailable).toBeUndefined();
  const { pictures } = await run("sprite", workflow, outputs);
  expect(pictures).toHaveLength(1);
  expect(pictures[0]).toMatchObject({ width: 64, height: 64, rankScore: expect.any(Number) });
  expect(pictures[0].opaque).toBeUndefined();
  const { data } = await sharp(pictures[0].bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  expect(data[3]).toBe(0);
}, 600_000);

live("each Ideogram starter makes a full-size picture, and an edit starts from another picture", async () => {
  const four = await starter("ideogram-4");
  expect((await run("ideogram-4", four.workflow, four.outputs)).pictures[0]).toMatchObject({ kind: "concept_art", width: 1024, height: 1024 });
  const plain = await starter("ideogram-4.6");
  const made = await run("ideogram-4.6", plain.workflow, plain.outputs);
  expect(made.pictures[0].width).toBeGreaterThanOrEqual(1024);
  expect(made.texts[0]).toContain("high_level_description");
  const edit = await starter("ideogram-4.6-edit");
  const edited = await run("ideogram-4.6-edit", edit.workflow, edit.outputs, { source: await comfyReference(made.pictures[0].bytes, false) });
  expect(edited.pictures[0]).toMatchObject({ width: made.pictures[0].width, height: made.pictures[0].height });
}, 900_000);

live("a concept picture can guide a sprite", async () => {
  const { workflow, outputs } = await starter("flux3-pixel");
  const concept = `${out}/ideogram-4-0.png`;
  workflow.positive.inputs.text = "Spellsource pixel art character sprite illustration of the brass owl in the first image, standing on two stacked books. " +
    "The sprite stands alone on a flat fuchsia background with empty space on every side. Draw each art pixel as a square 8x8 block.";
  workflow.references = { class_type: "ReferenceMultiLatent", inputs: { positive: ["positive", 0], negative: ["zero", 0], vae: ["vae", 0],
    resolution: "keep resolution", "images.image0": ["concept", 0] } };
  Object.assign(workflow.sampler.inputs, { positive: ["references", 0], negative: ["references", 1] });
  const { pictures } = await run("concept-sprite", workflow, outputs, { concept: await comfyReference(fs.readFileSync(concept), false) });
  expect(pictures[0]).toMatchObject({ width: 64, height: 64 });
  expect(pictures[0].opaque).toBeUndefined();
}, 600_000);
