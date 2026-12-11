import { getPrompt } from "./art-prompt";

const args = { positiveText: 'Stone "golem"\nwith violet armor', negativeText: "", seed: "0" };

test("distilled text generation uses the registered adapter and native sprite output", () => {
  const graph = getPrompt({...args, batchSize: 3});
  expect(graph.model.inputs.unet_name).toBe("flux3-image-klein-int8-convrot.safetensors");
  expect(graph.adapter.inputs.lora_name).toBe("flux3-pixel-v56.safetensors");
  expect(graph.latent.inputs.batch_size).toBe(3);
  expect(graph.sampler.inputs).toMatchObject({seed: 0, steps: 16, cfg: 1, sampler_name: "euler", scheduler: "simple", negative: ["zero", 0]});
  expect(graph.zero.class_type).toBe("ConditioningZeroOut");
  expect(graph.positive.inputs.text).toContain(args.positiveText);
  expect(graph.save.inputs.images).toEqual(["native", 0]);
  expect(graph.hash.inputs.images).toEqual(["native", 0]);
  expect(Object.values(graph).some(n => n.class_type === "ModelSamplingFlux")).toBe(false);
  expect(() => getPrompt({...args, batchSize: 9})).toThrow();
});

test("the composition prompt and the two latent inputs preserve prop and style order", () => {
  const graph = getPrompt(args, [{role:"prop",url:"data:image/png;base64,abc"}, {role:"style",url:"s3://art/example.png"}]);
  expect(graph.ref0.inputs.value).toBe("data:image/png;base64,abc");
  expect(graph.ref1.inputs.value).toBe("s3://art/example.png");
  expect(graph.positive.inputs.text).toContain("the first image as the prop reference. Use the second image as the style reference.");
  expect(graph.references.inputs).toMatchObject({resolution:"keep resolution", "images.image0":["ref0",0], "images.image1":["ref1",0]});
  expect(graph.sampler.inputs).toMatchObject({positive:["references",0],negative:["references",1]});
});

test("the native Trainer finish keys the requested matte on the measured sprite grid", () => {
  const graph = getPrompt({...args, backgroundSource: "border", backgroundHex: "#ff00ff"});
  expect(graph.native.inputs).toMatchObject({
    image: ["decoded", 0], scale: 8, grid_method: "measured-ppa", palette: "drawn:0.02",
    background_source: "border", background_hex: "#ff00ff", reject_degenerate: true
  });
});
