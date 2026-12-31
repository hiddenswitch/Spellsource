import workflow from "./krea2-workflow.json";
import { loraPixelScale, type ComfyGraph } from "./comfy-graph";
import type { PromptNode } from "../__generated__/comfyclient";

export interface MutationGenerateArtArgs {
  positiveText: string;
  negativeText: string;
  seed: string | number;
  batchSize?: number;
  width?: number;
  height?: number;
  /** Maximum painted span in a fixed 8px VFX cell. Opts into the particle workflow. */
  particleSize?: number;
  /** Optional Krea 2 LoRA checkpoint filename override (e.g. a specific global_step). */
  loraName?: string;
}

export function resolveArtSeed(value: string | number) {
  const seed = value == null || String(value).trim() === "" ? NaN : Number(value);
  return Number.isSafeInteger(seed) && seed >= 0 ? seed : Math.floor(Math.random() * 10000000);
}

export function artBatchSize(value = 1) {
  if (!Number.isInteger(value) || value < 1 || value > 8) throw new Error("Choose between 1 and 8 images");
  return value;
}

export const artModelUri = "models:/krea2-sprites-s8-fit/44";
export const artLoraName = "krea2-sprites-s8-fit-global_step35761.safetensors";
export const particleLora = "krea2-sprites-s8-vl-mix-final.safetensors";
export const particleGrid = 16;
export const particleCell = 8;
export const particleCanvas = particleGrid * 8;
export class ParticleInputError extends Error {}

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

export function particleMatte(prompt: string, hex?: string) {
  const chosen = MATTES.find(m => m.hex === hex?.toLowerCase());
  if (chosen && !/\bbackground\b/i.test(prompt)) {
    return {text: `${prompt} Centered on a solid ${chosen.name} background.`, hex: chosen.hex};
  }
  const matte = withSpriteMatte(prompt);
  const key = hex?.toLowerCase() ?? matte.hex;
  if (!key || (matte.hex && key !== matte.hex)) throw new ParticleInputError("Match the prompt's solid background to backgroundHex.");
  return {text: matte.text, hex: key};
}

// Shared by the private art API and the agent's Krea presets. A tiny mark
// doesn't have enough repeating edges to infer its pitch from the VAE output.
export function configureParticleGraph(graph: ComfyGraph, args: {
  particleSize: number; width?: number; height?: number; backgroundSource?: string;
  projection?: string; backgroundHex?: string; batchSize?: number; loraName?: string;
}, prompt: string, guided: boolean) {
  if (!Number.isInteger(args.particleSize) || args.particleSize < 1 || args.particleSize > particleCell ||
      (args.width ?? particleCanvas) !== particleCanvas || (args.height ?? particleCanvas) !== particleCanvas ||
      (args.backgroundSource ?? "border") !== "border" || (args.projection ?? "orthogonal") !== "orthogonal") {
    throw new ParticleInputError("Use particleSize 1–8 on a 128x128 canvas with a keyed border and orthogonal projection.");
  }
  const matte = particleMatte(prompt, args.backgroundHex);
  graph.adapter.inputs.lora_name = args.loraName ?? particleLora;
  graph.positive = {class_type: "CLIPTextEncode", inputs: {clip: ["clip", 0], text: matte.text}};
  Object.assign(graph.native.inputs, {grid_method: "nominal0", scale: 8, background_hex: matte.hex,
    background_source: "border", projection: "orthogonal", reject_degenerate: false});
  const count = artBatchSize(args.batchSize);
  if (guided) {
    // Seed the latent with the actual small drawing. A semantic reference
    // alone cannot preserve a five-pixel contour at this resolution.
    graph.encode = {class_type: "VAEEncode", inputs: {pixels: ["ref0", 0], vae: ["vae", 0]}};
    graph.latent = {class_type: "RepeatLatentBatch", inputs: {samples: ["encode", 0], amount: count}};
    (graph.sampler ?? graph.sample).inputs.denoise = 0.32;
  } else {
    Object.assign(graph.latent.inputs, {width: particleCanvas, height: particleCanvas, batch_size: count});
  }
}

export function getPrompt(args: MutationGenerateArtArgs & {
  backgroundSource?: "border" | "rect" | "none";
  projection?: "orthogonal" | "iso_2to1";
  backgroundHex?: string;
}, references: ArtReference[] = []) {
  const graph: Record<string, PromptNode> = JSON.parse(JSON.stringify(workflow));
  graph.sampler.inputs.seed = resolveArtSeed(args.seed);
  if (args.particleSize !== undefined) {
    if (references.length > 1) throw new Error("Use just one particle guide.");
    if (references[0]) graph.ref0 = {class_type: "LoadImageFromURL", inputs: {value: references[0].url}};
    configureParticleGraph(graph, {...args, particleSize: args.particleSize}, args.positiveText.trim(), !!references.length);
    return graph;
  }
  const backgroundSource = args.backgroundSource ?? "border";
  if (args.loraName) {
    graph.adapter.inputs.lora_name = args.loraName;
    const scale = loraPixelScale(args.loraName);
    if (scale) {
      graph.native.inputs.scale = scale;
      graph.native.inputs.upscale_factor = scale;
    }
  }
  const brief = args.positiveText.trim();
  const matte = backgroundSource === "border" ? withSpriteMatte(brief) : {text: brief, hex: undefined};
  const activeReferences = references.slice(0, 3);
  const ordinals = ["first", "second", "third"] as const;
  const promptText = [matte.text, ...activeReferences.map(({role}, index) =>
    `Use the ${ordinals[index]} image as the ${role} reference.`
  )].join(" ");
  graph.latent.inputs.batch_size = artBatchSize(args.batchSize);
  if (typeof args.width === "number") graph.latent.inputs.width = args.width;
  if (typeof args.height === "number") graph.latent.inputs.height = args.height;
  graph.native.inputs.background_source = backgroundSource;
  graph.native.inputs.background_hex = args.backgroundHex ?? matte.hex ?? "";
  graph.native.inputs.projection = args.projection ?? "orthogonal";
  if (activeReferences.length > 0) {
    const editInputs: PromptNode["inputs"] = {
      clip: ["clip", 0],
      prompt: promptText,
    };
    activeReferences.forEach((ref, index) => {
      const refNodeId = `ref${index}`;
      graph[refNodeId] = {
        class_type: "LoadImageFromURL",
        inputs: { value: ref.url },
      };
      editInputs[`image${index + 1}`] = [refNodeId, 0];
    });
    graph.positive = {
      class_type: "TextEncodeQwenImageEditPlus",
      inputs: editInputs,
    };
  } else {
    graph.positive.inputs.text = promptText;
  }
  return graph;
}
