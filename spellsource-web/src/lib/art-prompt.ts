import workflow from "./flux3-workflow.json";
import type { PromptNode } from "../__generated__/comfyclient";

export interface MutationGenerateArtArgs {
  positiveText: string;
  negativeText: string;
  seed: string | number;
  batchSize?: number;
}

export function resolveArtSeed(value: string | number) {
  const seed = value == null || String(value).trim() === "" ? NaN : Number(value);
  return Number.isSafeInteger(seed) && seed >= 0 ? seed : Math.floor(Math.random() * 10000000);
}

export function artBatchSize(value = 1) {
  if (!Number.isInteger(value) || value < 1 || value > 8) throw new Error("Choose between 1 and 8 images");
  return value;
}

export const artModelUri = "models:/flux3-pixel/56";

export interface ArtReference {
  role: "prop" | "style";
  url: string;
}

export function getPrompt(args: MutationGenerateArtArgs & {
  backgroundSource?: "border" | "rect" | "none";
  projection?: "orthogonal" | "iso_2to1";
}, references: ArtReference[] = []) {
  const graph: Record<string, PromptNode> = JSON.parse(JSON.stringify(workflow));
  graph.positive.inputs.text = [args.positiveText.trim(), ...references.map(({role}, index) =>
    `Use the ${index === 0 ? "first" : "second"} image as the ${role} reference.`
  )].join(" ");
  graph.sampler.inputs.seed = resolveArtSeed(args.seed);
  graph.latent.inputs.batch_size = artBatchSize(args.batchSize);
  graph.native.inputs.background_source = args.backgroundSource ?? "border";
  graph.native.inputs.projection = args.projection ?? "orthogonal";
  for (let i = 0; i < 2; i++) {
    if (references[i]) graph[`ref${i}`].inputs.value = references[i].url;
    else {
      delete graph[`ref${i}`];
      delete graph.references.inputs[`images.image${i}`];
    }
  }
  if (!references.length) {
    delete graph.references;
    graph.sampler.inputs.positive = ["positive", 0];
    graph.sampler.inputs.negative = ["zero", 0];
  }
  return graph;
}
