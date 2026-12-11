/** @jest-environment node */
import fs from "node:fs";
import sharp from "sharp";
import type { ComfyGraph, ComfyOutput } from "../../lib/comfy-graph";
import { comfyCatalogue } from "../../server/comfy-client";
import { comfyReference, inspectComfy, prepareComfyRun, runComfyGraph } from "../../server/authoring/comfy-tools";

// Set COMFY_URL to a ComfyUI with the workshop models and COMFY_LIVE_OUT to a folder for the pictures.
const out = process.env.COMFY_LIVE_OUT;
const live = out ? it : it.skip;

async function run(name: string, workflow: ComfyGraph, outputs: ComfyOutput[], images: Record<string, string> = {}) {
  const { graph } = prepareComfyRun({ brief: name, workflow, outputs, images }, await comfyCatalogue());
  const result = await runComfyGraph(graph, images, outputs);
  result.pictures.forEach((picture, index) => fs.writeFileSync(`${out}/${name}-${index}.png`, picture.bytes));
  return result;
}
const starter = async (workflow: "flux3-pixel" | "ideogram-4.6") =>
  inspectComfy(await comfyCatalogue(), { workflow }) as unknown as { workflow: ComfyGraph; outputs: ComfyOutput[]; unavailable?: string[] };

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

live("a concept picture can guide a sprite", async () => {
  const { workflow, outputs } = await starter("flux3-pixel");
  const concept = process.env.COMFY_LIVE_CONCEPT!;
  workflow.positive.inputs.text = "Spellsource pixel art character sprite illustration of the brass owl in the first image, standing on two stacked books. " +
    "The sprite stands alone on a flat fuchsia background with empty space on every side. Draw each art pixel as a square 8x8 block.";
  workflow.references = { class_type: "ReferenceMultiLatent", inputs: { positive: ["positive", 0], negative: ["zero", 0], vae: ["vae", 0],
    resolution: "keep resolution", "images.image0": ["concept", 0] } };
  Object.assign(workflow.sampler.inputs, { positive: ["references", 0], negative: ["references", 1] });
  const { pictures } = await run("concept-sprite", workflow, outputs, { concept: await comfyReference(fs.readFileSync(concept), false) });
  expect(pictures[0]).toMatchObject({ width: 64, height: 64 });
  expect(pictures[0].opaque).toBeUndefined();
}, 600_000);
