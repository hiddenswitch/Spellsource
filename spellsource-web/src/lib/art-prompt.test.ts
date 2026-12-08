import { getPrompt } from "./art-prompt";

test("art prompts preserve literal user text and seed zero across requests", () => {
  const positiveText = 'Stone "golem"\nC:\\art $& $NEGATIVE_TEXT';
  const negativeText = 'light "halo" $$';
  const first = getPrompt({positiveText, negativeText, seed: "0"});
  const second = getPrompt({positiveText: "dragon", negativeText: "", seed: 42});
  const texts = Object.values(first).filter(node => node.class_type === "CLIPTextEncode");
  expect(texts.map(node => node.inputs.text)).toEqual([positiveText, negativeText]);
  expect(Object.values(first).find(node => node.class_type === "KSampler")!.inputs.seed).toBe(0);
  expect(Object.values(second).find(node => node.class_type === "KSampler")!.inputs.seed).toBe(42);
});

test("the Comfy workflow renders the requested batch and rejects an invalid size", () => {
  const args = { positiveText: "fox", negativeText: "", seed: 0 };
  const latent = Object.values(getPrompt({ ...args, batchSize: 3 })).find(node => node.class_type === "EmptyLatentImage");
  expect(latent?.inputs.batch_size).toBe(3);
  expect(() => getPrompt({ ...args, batchSize: 9 })).toThrow();
});
