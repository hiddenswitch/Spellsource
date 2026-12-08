import workflow from "../__generated__/sdxl-ordinary.json";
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

export function getPrompt({ positiveText, negativeText, seed, batchSize }: MutationGenerateArtArgs) {
  const prompt: Record<string, PromptNode> = JSON.parse(JSON.stringify(workflow));
  for (const node of Object.values(prompt)) {
    if (node.inputs.text === "$POSITIVE_TEXT") node.inputs.text = (positiveText ?? "").trim();
    else if (node.inputs.text === "$NEGATIVE_TEXT") node.inputs.text = (negativeText ?? "").trim();
    if (node.class_type === "EmptyLatentImage") node.inputs.batch_size = artBatchSize(batchSize);
    if (node.class_type === "KSampler") node.inputs.seed = resolveArtSeed(seed);
  }
  return prompt;
}

export const referenceEditModelUri = "models:/qwen_image21-edit-photoreal-rgba-s8-c512-cv3-r128/118";
