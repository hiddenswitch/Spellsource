/** @jest-environment node */
import sharp from "sharp";
import { checkGraph, completeGraph, nodeAllowed, pixelAdapter, pixelReports, type ComfyCatalogue, type ComfyGraph } from "../../lib/comfy-graph";
import { getPrompt } from "../../lib/art-prompt";
import { comfyCatalogue, withoutPngText } from "../../server/comfy-client";
import { comfyReference, inspectComfy, prepareComfyRun, runComfyGraph } from "../../server/authoring/comfy-tools";
import fixture from "./fixtures/comfy-catalogue.json";

const catalogue = fixture as unknown as ComfyCatalogue;
const starter = (workflow: "flux3-pixel" | "krea2-pixel" | "krea2-pixel-ref" | "moss_image-s16-c1024" | "fibo2-s16-c1024" | "ideogram-4" | "ideogram-4.6" | "ideogram-4.6-edit") =>
  inspectComfy(catalogue, { workflow }) as { workflow: ComfyGraph; outputs: Parameters<typeof checkGraph>[3]; unavailable?: string[] };
const fetchBefore = global.fetch;
afterEach(() => { global.fetch = fetchBefore; });

it.each(["flux3-pixel", "krea2-pixel", "krea2-pixel-ref", "moss_image-s16-c1024", "fibo2-s16-c1024", "ideogram-4", "ideogram-4.6", "ideogram-4.6-edit"] as const)("the %s starter runs on the installed nodes and models (both inspect and preset mode)", name => {
  expect(starter(name).unavailable).toBeUndefined();
  const images: Record<string, string> | undefined = name === "krea2-pixel-ref" ? { ref0: "data:image/png;base64,abc" }
    : name === "ideogram-4.6-edit" ? { source: "data:image/png;base64,abc" }
    : undefined;
  const prepared = prepareComfyRun({ preset: name, prompt: "A pixel-art lion cub on fuchsia", images }, catalogue);
  expect(prepared.outputs.length).toBeGreaterThan(0);
  expect(prepared.graph).toBeTruthy();
});

it("lists the models and describes the choices of a node", () => {
  expect(inspectComfy(catalogue, {})).toMatchObject({ models: {
    diffusion_models: expect.arrayContaining(["ideogram4_int8_convrot.safetensors", "ideogram_4.6_int8_convrot.safetensors"]),
    loras: expect.arrayContaining(["flux3-pixel-v56.safetensors"]),
  } });
  expect(inspectComfy(catalogue, { nodes: ["PixelArtFixSprite"] })).toMatchObject({ nodes: [{ required: { background_source: { choices: ["border", "rect", "none"] } } }] });
  expect(inspectComfy(catalogue, { query: "ideogram scheduler" })).toMatchObject({ matches: [{ name: "Ideogram4Scheduler" }] });
});

it.each(["EvalPython_1_1", "LoadImageFromURL", "SaveImagesResponse", "SaveImage", "LoadImageOutput", "UriFormat", "OpenAILanguageModelLoader",
  "OpenModelState", "Painter", "StringFormat", "StartLoop", "EndLoop", "LoopIteration", "Regex", "RegexReplace", "PixelArtPaletteDecode", "constructor"])("refuses %s", name => {
  const info = Object.hasOwn(catalogue, name) ? catalogue[name] : {};
  if (name !== "constructor") expect(nodeAllowed(name, info)).toBe(false);
  const { workflow, outputs } = starter("ideogram-4");
  const graph = { ...workflow, extra: { class_type: name, inputs: {} } };
  expect(checkGraph(graph, catalogue, [], outputs).join("\n")).toMatch(new RegExp("extra: .*" + name));
});

it.each(["moss_image-s16-c1024", "fibo2-s16-c1024"] as const)("%s uses its own adapter, scale and sampler", name => {
  const { workflow } = starter(name);
  const moss = name.startsWith("moss");
  expect(pixelAdapter(workflow)).toEqual({modelUri: "models:/" + name + (moss ? "/42" : "/2"), scale: 16});
  expect(workflow.latent.inputs).toMatchObject({width: 1024, height: 1024});
  expect(workflow.native.inputs.scale).toBe(16);
  expect(workflow[moss ? "guidance" : "guider"].inputs.model).toEqual(["adapter", 0]);
  expect(workflow[moss ? "sample" : "sigmas"].inputs.steps).toBe(50);
});

it("Krea 2 samples through the default krea2-sprites-s8-vl-mix-latest adapter at 544x544 in both t2i and ref+t2i", () => {
  const { workflow } = starter("krea2-pixel");
  expect(workflow.adapter).toEqual({class_type: "LoraLoaderModelOnly", inputs: {
    model: ["model", 0], lora_name: "krea2-sprites-s8-vl-mix-latest.safetensors", strength_model: 1,
  }});
  expect(workflow.sample.inputs.model).toEqual(["adapter", 0]);
  expect(workflow.latent.inputs).toMatchObject({width: 544, height: 544});
  expect(workflow.positive.class_type).toBe("CLIPTextEncode");

  const refStarter = starter("krea2-pixel-ref");
  expect(refStarter.workflow.adapter.inputs.lora_name).toBe("krea2-sprites-s8-vl-mix-latest.safetensors");
  expect(refStarter.workflow.latent.inputs).toMatchObject({width: 544, height: 544});
  expect(refStarter.workflow.positive.class_type).toBe("TextEncodeQwenImageEditPlus");
  expect(refStarter.workflow.positive.inputs).toMatchObject({clip: ["clip", 0], image1: ["ref0", 0]});
  expect(refStarter.workflow.positive.inputs.vae).toBeUndefined();
  expect(checkGraph(refStarter.workflow, catalogue, ["ref0"], refStarter.outputs)).toEqual([]);
});

it.each(["flux3-pixel", "krea2-pixel", "krea2-pixel-ref", "moss_image-s16-c1024", "fibo2-s16-c1024"] as const)("%s pixel art must leave through the fixer", name => {
  const { workflow } = starter(name);
  const images = name === "krea2-pixel-ref" ? ["ref0"] : [];
  const check = (kind: "pixel_art" | "concept_art", node: string, slot = 0) => checkGraph(workflow, catalogue, images, [{ kind, node, slot }]);
  expect(check("pixel_art", "native")).toEqual([]);
  expect(check("pixel_art", "native", 1).join()).toContain("native_image");
  expect(check("pixel_art", "decoded").join()).toContain("native_image");
  expect(check("concept_art", "decoded").join()).toContain("PixelArtFixSprite");
});

it("names the node and input for every mistake", () => {
  const { workflow, outputs } = starter("ideogram-4");
  const graph: ComfyGraph = JSON.parse(JSON.stringify(workflow));
  graph.model.inputs.unet_name = "someone-elses-model.safetensors";
  graph.latent.inputs.width = 9000;
  graph.image.inputs.vae = ["missing", 0];
  graph.guider.inputs.positive = ["vae", 0];
  graph.sigmas.inputs.sharpness = 2;
  delete graph.positive.inputs.clip;
  const problems = checkGraph(graph, catalogue, [], outputs).join("\n");
  for (const message of ["model.unet_name", "latent.width: the limit is 2048", "image.vae: there is no node missing",
    "guider.positive: expected CONDITIONING and got VAE", "sigmas: Ideogram4Scheduler has no input called sharpness",
    "positive: CLIPTextEncode needs the input clip"]) expect(problems).toContain(message);
  expect(() => prepareComfyRun({ brief: "owl", workflow: graph, outputs }, catalogue)).toThrow("did not run");
});

it("an authored graph cannot replace the nodes the server adds", () => {
  const { workflow, outputs } = starter("ideogram-4");
  expect(checkGraph({ ...workflow, workshop_0: workflow.image }, catalogue, [], outputs).join()).toContain("reserved");
  expect(checkGraph(workflow, catalogue, ["image"], outputs).join()).toContain("same ID");
});

it("the finished graph reads references, saves pictures and keeps the fixer report", () => {
  const { workflow } = starter("flux3-pixel");
  const graph = completeGraph(workflow, { donor: "data:image/png;base64,abc" }, [{ kind: "pixel_art", node: "native", slot: 0 }]);
  expect(graph.donor).toEqual({ class_type: "LoadImageFromURL", inputs: { value: "data:image/png;base64,abc" } });
  expect(graph.workshop_0.inputs.images).toEqual(["native", 0]);
  expect(graph.workshop_0_report.inputs.source).toEqual(["native", 2]);
  expect(workflow).not.toHaveProperty("workshop_0");
});

it("returns sprites with their score and reports a background that stayed", async () => {
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: "#ff00ff" } }).png().toBuffer();
  const id = "9b109fab-781c-49a5-9e1d-b0ccb8eecac2";
  global.fetch = jest.fn()
    .mockResolvedValueOnce(Response.json({ prompt_id: id }, { status: 202 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ workshop_0: { images: [{ filename: "a.png" }] }, workshop_0_report: { text: [JSON.stringify([{ rank_score: -0.4 }])] } }))
    .mockResolvedValueOnce(new Response(new Uint8Array(png)));
  const { pictures } = await runComfyGraph(starter("flux3-pixel").workflow, {}, [{ kind: "pixel_art", node: "native", slot: 0 }]);
  expect(pictures).toMatchObject([{ kind: "pixel_art", width: 64, height: 64, rankScore: -0.4, opaque: true }]);
});

it("a saved picture does not carry the workflow or its private references", async () => {
  const plain = await sharp({ create: { width: 2, height: 2, channels: 4, background: "#123456" } }).png().toBuffer();
  const text = Buffer.from("prompt\0data:image/png;base64,private");
  const chunk = Buffer.concat([Buffer.alloc(4), Buffer.from("tEXt"), text, Buffer.alloc(4)]);
  chunk.writeUInt32BE(text.length);
  const tagged = Buffer.concat([plain.subarray(0, 33), chunk, plain.subarray(33)]);
  expect(withoutPngText(tagged).equals(withoutPngText(plain))).toBe(true);
  expect(withoutPngText(tagged).includes("private")).toBe(false);
  expect(withoutPngText(Buffer.concat([tagged,text]))).toEqual(plain);
  expect(() => withoutPngText(plain.subarray(0,33))).toThrow("Missing PNG end");
});

it("passes on what ComfyUI says is wrong without its traceback", async () => {
  global.fetch = jest.fn().mockResolvedValue(Response.json({ extra_info: { traceback: ["File /opt/venv/secret.py"],
    node_errors: { model: { class_type: "UNETLoader", errors: [{ message: "Value not in list", details: "unet_name" }] } } } }, { status: 400 }));
  const run = runComfyGraph(starter("ideogram-4").workflow, {}, starter("ideogram-4").outputs);
  await expect(run).rejects.toThrow("model (UNETLoader): Value not in list: unet_name");
  await expect(run).rejects.not.toThrow("traceback");
});

it("stopping a response stops waiting for the picture", async () => {
  global.fetch = jest.fn().mockResolvedValueOnce(Response.json({ prompt_id: "9b109fab-781c-49a5-9e1d-b0ccb8eecac2" }, { status: 202 }))
    .mockResolvedValue(new Response(null, { status: 204 }));
  const stop = new AbortController();
  const run = runComfyGraph(starter("ideogram-4").workflow, {}, starter("ideogram-4").outputs, { signal: stop.signal });
  setTimeout(() => stop.abort(), 20);
  await expect(run).rejects.toThrow(/abort/i);
});

it("sprites keep square blocks and other references keep their size", async () => {
  const size = async (url: string) => { const { width, height } = await sharp(Buffer.from(url.split(",")[1], "base64")).metadata(); return [width, height]; };
  const image = (width: number, height: number) => sharp({ create: { width, height, channels: 4, background: "#00000000" } }).png().toBuffer();
  expect(await size(await comfyReference(await image(64, 48), true))).toEqual([512, 384]);
  expect(await size(await comfyReference(await image(64, 48), false))).toEqual([64, 48]);
  expect(await size(await comfyReference(await image(3000, 1500), false))).toEqual([2048, 1024]);
});

it("every isolated sprite prompt gives the fixer a background to remove", () => {
  const native = (positiveText: string, more = {}) => {
    const graph = getPrompt({ positiveText, negativeText: "", seed: 1, ...more });
    return [graph.positive.inputs.text as string, graph.native.inputs.background_hex];
  };
  expect(native("a brass owl")).toEqual([expect.stringContaining("flat fuchsia background"), "#ff00ff"]);
  expect(native("a violet crystal")).toEqual([expect.stringContaining("flat highlighter green background"), "#aaff00"]);
  expect(native("a crystal. Palette: #e040c0")[1]).toBe("#aaff00");
  expect(native("an owl on a flat fuchsia background.")).toEqual(["an owl on a flat fuchsia background.", "#ff00ff"]);
  expect(native("an owl on a flat teal background.")).toEqual(["an owl on a flat teal background.", ""]);
  expect(native("a library at night", { backgroundSource: "none" })).toEqual(["a library at night", ""]);
});

it("reads only well-formed fixer reports", () => {
  expect(pixelReports({ text: ['[{"rank_score":1}]'] })).toEqual([{ rank_score: 1 }]);
  for (const value of [undefined, {}, { text: ["not json"] }, { text: ['{"a":1}'] }]) expect(pixelReports(value)).toEqual([]);
});

it("the node list survives a slow or restarting ComfyUI", async () => {
  const start = Date.now();
  const clock = jest.spyOn(Date, "now").mockReturnValue(start);
  try {
    const down = new Error("timed out");
    global.fetch = jest.fn().mockRejectedValue(down);
    await expect(comfyCatalogue()).rejects.toThrow("timed out");
    expect(global.fetch).toHaveBeenCalledTimes(3);
    global.fetch = jest.fn().mockRejectedValueOnce(down).mockResolvedValueOnce(Response.json({ KSampler: {} }));
    expect(await comfyCatalogue()).toEqual({ KSampler: {} });
    clock.mockReturnValue(start + 6 * 60_000);
    global.fetch = jest.fn().mockRejectedValue(down);
    expect(await comfyCatalogue()).toEqual({ KSampler: {} });
    global.fetch = jest.fn().mockResolvedValue(Response.json({ VAEDecode: {} }));
    expect(await comfyCatalogue()).toEqual({ VAEDecode: {} });
  } finally { clock.mockRestore(); }
});
