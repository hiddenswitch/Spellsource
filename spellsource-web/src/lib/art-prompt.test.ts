import { artLoraName, artModelUri, getPrompt } from "./art-prompt";

const args = { positiveText: 'Stone "golem"\nwith violet armor', negativeText: "", seed: "0" };

test("t2i generation uses the promoted krea2-sprites-s8-fit step 35761 checkpoint at 544x544 and native sprite output", () => {
  expect(artModelUri).toBe("models:/krea2-sprites-s8-fit/44");
  expect(artLoraName).toBe("krea2-sprites-s8-fit-global_step35761.safetensors");
  const graph = getPrompt({...args, batchSize: 3});
  expect(graph.model.inputs.unet_name).toBe("krea2_turbo_int8_convrot.safetensors");
  expect(graph.adapter.inputs.lora_name).toBe("krea2-sprites-s8-fit-global_step35761.safetensors");
  expect(graph.clip.inputs).toMatchObject({clip_name: "qwen3vl_4b_bf16.safetensors", type: "krea2"});
  expect(graph.vae.inputs.vae_name).toBe("qwen_image_vae.safetensors");
  expect(graph.latent.class_type).toBe("EmptyLatentImage");
  expect(graph.latent.inputs).toMatchObject({width: 544, height: 544, batch_size: 3});
  expect(graph.sampler.inputs).toMatchObject({seed: 0, steps: 8, cfg: 1, sampler_name: "euler", scheduler: "simple", positive: ["positive", 0], negative: ["zero", 0]});
  expect(graph.zero.class_type).toBe("ConditioningZeroOut");
  expect(graph.positive.class_type).toBe("CLIPTextEncode");
  expect(graph.positive.inputs.text).toContain(args.positiveText);
  expect(graph.ref0).toBeUndefined();
  expect(graph.save.inputs.images).toEqual(["native", 0]);
  expect(graph.hash.inputs.images).toEqual(["native", 0]);
  expect(Object.values(graph).some(n => n.class_type === "ModelSamplingFlux")).toBe(false);
  expect(() => getPrompt({...args, batchSize: 9})).toThrow();
});

test("ref+t2i encodes up to 3 reference images with TextEncodeQwenImageEditPlus (no vae) at 544x544", () => {
  const graph = getPrompt(args, [
    {role:"prop",url:"data:image/png;base64,abc"},
    {role:"style",url:"s3://art/example.png"},
    {role:"prop",url:"s3://art/extra.png"},
  ]);
  expect(graph.latent.inputs).toMatchObject({width: 544, height: 544, batch_size: 1});
  expect(graph.ref0.inputs.value).toBe("data:image/png;base64,abc");
  expect(graph.ref1.inputs.value).toBe("s3://art/example.png");
  expect(graph.ref2.inputs.value).toBe("s3://art/extra.png");
  expect(graph.positive.class_type).toBe("TextEncodeQwenImageEditPlus");
  expect(graph.positive.inputs).toMatchObject({
    clip: ["clip", 0],
    image1: ["ref0", 0],
    image2: ["ref1", 0],
    image3: ["ref2", 0],
  });
  expect(graph.positive.inputs.vae).toBeUndefined();
  expect(graph.positive.inputs.prompt).toContain("Use the first image as the prop reference. Use the second image as the style reference. Use the third image as the prop reference.");
  expect(graph.zero.inputs.conditioning).toEqual(["positive", 0]);
  expect(graph.sampler.inputs).toMatchObject({positive:["positive",0],negative:["zero",0]});
});

test("the native Trainer finish keys the requested matte on the measured sprite grid", () => {
  const graph = getPrompt({...args, backgroundSource: "border", backgroundHex: "#ff00ff"});
  expect(graph.native.inputs).toMatchObject({
    image: ["decoded", 0], scale: 8, grid_method: "measured-ppa", palette: "drawn:0.02",
    background_source: "border", background_hex: "#ff00ff", reject_degenerate: true
  });
});
