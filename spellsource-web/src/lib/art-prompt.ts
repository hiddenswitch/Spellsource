import workflow from "../__generated__/sdxl-ordinary.json";
import type { PromptNode } from "../__generated__/comfyclient";

export interface MutationGenerateArtArgs {
  positiveText: string;
  negativeText: string;
  seed: string | number;
}

export function resolveArtSeed(value: string | number) {
  const seed = value == null || String(value).trim() === "" ? NaN : Number(value);
  return Number.isSafeInteger(seed) && seed >= 0 ? seed : Math.floor(Math.random() * 10000000);
}

export function getPrompt({ positiveText, negativeText, seed }: MutationGenerateArtArgs) {
  const prompt: Record<string, PromptNode> = JSON.parse(JSON.stringify(workflow));
  for (const node of Object.values(prompt)) {
    if (node.inputs.text === "$POSITIVE_TEXT") node.inputs.text = (positiveText ?? "").trim();
    else if (node.inputs.text === "$NEGATIVE_TEXT") node.inputs.text = (negativeText ?? "").trim();
    if (node.class_type === "KSampler") node.inputs.seed = resolveArtSeed(seed);
  }
  return prompt;
}
