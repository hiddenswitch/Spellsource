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

// Use the same named matte for the RGB prompt and Trainer's background key.
export function spriteMatte(brief: string, palette: string[]) {
  const hasPink = /pink|magenta|fuchsia|purple|violet|plum/i.test(brief) || palette.some(hex =>
    /^#[0-9a-f]{6}$/i.test(hex) && parseInt(hex.slice(1, 3), 16) > 150 &&
      parseInt(hex.slice(3, 5), 16) < 115 && parseInt(hex.slice(5, 7), 16) > 120);
  return hasPink ? {name: "highlighter green", hex: "#aaff00"} : {name: "fuchsia", hex: "#ff00ff"};
}

const MATTES = [{name: "highlighter green", hex: "#aaff00"}, {name: "fuchsia", hex: "#ff00ff"}];

/** Gives an isolated sprite a background the fixer can key, unless the prompt already describes one. */
export function withSpriteMatte(prompt: string, palette: string[] = []): {text: string; hex?: string} {
  if (/\bbackground\b/i.test(prompt)) {
    const named = MATTES.find(({name}) => new RegExp(`\\b${name}\\b[^.]*\\bbackground\\b`, "i").test(prompt));
    return {text: prompt, hex: named?.hex};
  }
  const matte = spriteMatte(prompt, [...palette, ...prompt.match(/#[0-9a-f]{6}\b/gi) ?? []]);
  return {text: `${prompt} The sprite stands alone on a flat ${matte.name} background with empty space on every side.`, hex: matte.hex};
}

export interface ArtReference {
  role: "prop" | "style";
  url: string;
}

export function getPrompt(args: MutationGenerateArtArgs & {
  backgroundSource?: "border" | "rect" | "none";
  projection?: "orthogonal" | "iso_2to1";
  backgroundHex?: string;
}, references: ArtReference[] = []) {
  const graph: Record<string, PromptNode> = JSON.parse(JSON.stringify(workflow));
  const backgroundSource = args.backgroundSource ?? "border";
  const brief = args.positiveText.trim();
  const matte = backgroundSource === "border" ? withSpriteMatte(brief) : {text: brief, hex: undefined};
  graph.positive.inputs.text = [matte.text, ...references.map(({role}, index) =>
    `Use the ${index === 0 ? "first" : "second"} image as the ${role} reference.`
  )].join(" ");
  graph.sampler.inputs.seed = resolveArtSeed(args.seed);
  graph.latent.inputs.batch_size = artBatchSize(args.batchSize);
  graph.native.inputs.background_source = backgroundSource;
  graph.native.inputs.background_hex = args.backgroundHex ?? matte.hex ?? "";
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
