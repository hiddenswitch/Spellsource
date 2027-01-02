/** @jest-environment node */
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import sharp from "sharp";
import {boardLayout, boardPrompt, prepareBattlefield, readBoardGuide, regionNames, saveBoard} from "../../server/authoring/battlefield-layout";
import {prepareComfyRun, runComfyGraph} from "../../server/authoring/comfy-tools";
import {comfyCatalogue} from "../../server/comfy-client";
import {compileBoardLayout} from "../../server/authoring/luau-vfx-compiler";
import {createAuthoringAgentTools, formatToolResultForModel} from "../../server/authoring/tools";
import {manageGameSessionInputSchema} from "../../server/authoring/core/tool-core";
import type {ComfyCatalogue} from "../../lib/comfy-graph";
import fixture from "./fixtures/comfy-catalogue.json";

jest.mock("ai", () => ({tool:(definition: unknown) => definition}));
jest.mock("../../pages/api/art/generate", () => ({}));
jest.mock("../../server/comfy-client", () => ({...jest.requireActual("../../server/comfy-client"), comfyCatalogue:jest.fn()}));
jest.mock("../../server/authoring/comfy-tools", () => ({...jest.requireActual("../../server/authoring/comfy-tools"), runComfyGraph:jest.fn()}));
const mockFiles = new Map<string,Buffer>();
jest.mock("../../server/authoring/user-files", () => ({
  userUploadStore: (owner:string) => ({
    getArtifact: async (name:string) => ({bytes:mockFiles.get(owner+"/"+name)}),
    putArtifact: async (name:string, data:Buffer) => {
      mockFiles.set(owner+"/"+name, data);
      return {workspacePath:"/workspace/artifacts/"+name};
    },
    close: () => {},
  }),
}));

const owner = {userSub:"artist"};
const regions = regionNames.map(name => ({name, x:.5, y:name.startsWith("enemy_") ? .65 : .35, width:.6, height:.16, scale:1}));
const layout = {version:1, camera:"top_down", width:512, height:288, sketchSha256:"f".repeat(64), regions} as const;
const layoutPath = "/workspace/artifacts/arena/layout.json";
const preset = {preset:"krea2-battlefield", layoutPath, prompt:"a tidal court",seed:27} as const;
const catalogue = structuredClone(fixture) as unknown as ComfyCatalogue;
const lora = "krea2-illustrations-s4-sota";
for (const key of ["LoraLoaderModelOnly","LoraLoader"]) {
  const names = catalogue[key]?.input?.required?.lora_name?.[0] as string[];
  names?.push(lora+"-latest.safetensors",lora+"-global_step3004.safetensors");
}
const png = (w:number,h:number,alpha=1) => sharp({create:{width:w,height:h,channels:4,
  background:{r:46,g:70,b:93,alpha}}}).png().toBuffer();

test("projected camera sets Krea s4 dimensions and opaque measured grid independently of sprite presets", () => {
  for (const [width,height] of [[480,272],[512,288],[640,368],[320,256],[512,512],[640,640]]) {
    const {graph:g} = prepareComfyRun(preset,catalogue,{...layout,width,height});
    expect(g.latent.inputs).toEqual({width:4*width,height:4*height,batch_size:1});
    expect(g.adapter.inputs).toMatchObject({lora_name:lora+"-latest.safetensors",strength_model:1});
    expect(g.positive.inputs).toMatchObject({image1:["ref0",0],prompt:expect.stringContaining(`4x scale, of a ${width}x${height}-pixel full-bleed scene of a tidal court`)});
    expect(g.positive.inputs.vae).toBeUndefined();
    expect(g.native.inputs).toMatchObject({background_source:"none",scale:4,grid_method:"measured-ppa",alpha_mode:"rgb"});
    expect(g.sample.inputs).toMatchObject({seed:27,steps:8,cfg:1,sampler_name:"euler",scheduler:"simple",denoise:1});
    expect(Object.values(g).some(n => n.class_type === "ModelSamplingFlux")).toBe(false);
  }
  const iso = {...layout,camera:"dimetric"} as const;
  expect(boardPrompt(iso,"bridge")).toMatch(/^Use the 2:1 dimetric .*Tactical fantasy pixel art/);
  const pinned = prepareComfyRun({...preset,loraStep:3004},catalogue,iso).graph;
  expect(pinned.adapter.inputs.lora_name).toBe(lora+"-global_step3004.safetensors");
  expect(pinned.native.inputs.projection).toBe("iso_2to1");
  const big = prepareComfyRun(preset,catalogue,{...layout,width:640});
  expect(() => prepareComfyRun({workflow:big.graph,images:{ref0:"attached"},outputs:big.outputs},catalogue))
    .toThrow(/latent.width: the limit is 2048/);
  expect(prepareComfyRun({preset:"krea2-pixel-ref",images:{ref0:"attached"}},catalogue).graph.native.inputs.scale).toBe(8);
  for (const bad of [{width:544},{particleSize:5},{workflow:{}},{cardKey:"x"},{backgroundSource:"border" as const}])
    expect(() => prepareComfyRun({...preset,...bad},catalogue,layout)).toThrow(/krea2-battlefield/);
});

test("the agent sends the unscaled sketch, charges one image and returns a private playable manifest without card badges", async () => {
  const guide = await png(2048,1152);
  const image = await png(512,288);
  const sketchSha256 = createHash("sha256").update(guide).digest("hex");
  mockFiles.set("artist/arena/layout.json",Buffer.from(JSON.stringify({...layout,sketchSha256})));
  mockFiles.set("artist/arena/colored_sketch.png",guide);
  (comfyCatalogue as jest.MockedFunction<typeof comfyCatalogue>).mockResolvedValueOnce(catalogue);
  (runComfyGraph as jest.MockedFunction<typeof runComfyGraph>).mockResolvedValueOnce({id:"batch1",pictures:[{kind:"pixel_art",bytes:image,width:512,height:288}],texts:[]});
  const release = jest.fn();
  const quotaManager = {acquireLease:jest.fn(async()=>({release})), recordUsage:jest.fn()};
  const tool = createAuthoringAgentTools({...owner,projectId:"p",gqlClient:{},quotaManager} as any).run_comfy_workflow;
  const result = await tool.execute!(preset as any,{} as any) as any;
  expect(runComfyGraph).toHaveBeenCalledWith(expect.anything(),{ref0:"data:image/png;base64,"+guide.toString("base64")},
    expect.anything(),expect.anything());
  expect(quotaManager.recordUsage).toHaveBeenCalledWith({},expect.objectContaining({gpuImages:1,idempotencyKey:"batch1"}));
  expect(release).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({items:[],urls:[],width:512,height:288,seed:27});
  expect(result.media[0].base64Data).toBe(image.toString("base64"));
  const {battlefield} = await prepareBattlefield(owner,{manifestPath:result.manifestPath});
  expect(battlefield.base64Png).toBe(result.media[0].base64Data);
});

test("guide bytes must match the camera digest and belong to this workspace",async()=>{
  const image = await png(2048,1152);
  const sketchSha256 = createHash("sha256").update(image).digest("hex");
  mockFiles.set("artist/arena/layout.json",Buffer.from(JSON.stringify({...layout,sketchSha256,regions:[...regions].reverse()})));
  mockFiles.set("artist/arena/colored_sketch.png",image);
  const guide = await readBoardGuide(owner,layoutPath);
  expect(guide.ref0).toBe("data:image/png;base64,"+image.toString("base64"));
  expect(guide.layout.regions.map(r=>r.name)).toEqual(regionNames);
  await expect(readBoardGuide({userSub:"someone-else"},layoutPath)).rejects.toThrow();
  await expect(readBoardGuide(owner,layoutPath.replace("arena",".."))).rejects.toThrow();
  mockFiles.set("artist/arena/colored_sketch.png",await png(2048,1152,.5));
  await expect(readBoardGuide(owner,layoutPath)).rejects.toThrow(/sketch and markers/);
  expect(boardLayout.safeParse({...layout,regions:regions.map(r=>({...r,x:0}))}).success).toBe(false);
  expect(boardLayout.safeParse({...layout,regions:[regions[0],...regions.slice(0,-1)]}).success).toBe(false);
  expect(boardLayout.safeParse({...layout,width:513}).success).toBe(false);
});

test("Play pins the actual pixels and the server-compiled program and only creates a game when clicked", async()=>{
  const image = await png(512,288);
  const recipe={seed:27,lora,prompt:"the court"};
  await expect(saveBoard(owner,layout,await png(512,288,.9),recipe)).rejects.toThrow(/opaque/);
  await expect(saveBoard(owner,layout,await png(513,288),recipe)).rejects.toThrow(/512/);
  const {manifestPath} = await saveBoard(owner,layout,image,recipe);
  const source = readFileSync("../spellsource-authoring-sandbox/battlefield/layout.luau");
  mockFiles.set("artist/arena/layout.luau",source);
  const battlefield = {manifestPath,luauPath:"/workspace/artifacts/arena/layout.luau"};
  const startAuthoringMatch = jest.fn();
  const tool = createAuthoringAgentTools({...owner,projectId:"p",getHeadState:async()=>({headRevisionId:"r"}),
    gqlClient:{startAuthoringMatch}} as any).manage_game_session;
  const seat = {heroClass:"RED",hp:30,maxHp:30,mana:4,maxMana:4,handCardIds:[],deckCardIds:[]};
  const args = {operation:"start_match",mode:"BOT",scenario:{seed:1,player0:seat,player1:seat},battlefield};
  const reply = await tool.execute!(manageGameSessionInputSchema.parse(args),{} as any) as any;
  expect(startAuthoringMatch).not.toHaveBeenCalled();
  expect(reply.matchSetup.battlefield.base64Png).toBe(image.toString("base64"));
  expect(reply.matchSetup.battlefield.bytecodeB64.length).toBeGreaterThan(40);
  expect(reply.layoutValidation.probes).toBe(64);
  expect(reply.media[0]).toMatchObject({kind:"board_diagram", height:288});
  expect(reply.matchSetup.battlefield.views).toBeUndefined();
  expect(reply.layoutValidation.coverage.missed).toEqual([]);
  expect(JSON.stringify(formatToolResultForModel(reply))).not.toContain(reply.matchSetup.battlefield.base64Png);
  const command = {webglCommand:{battlefieldJson:JSON.stringify(reply.matchSetup.battlefield)}};
  expect(JSON.stringify(formatToolResultForModel(command))).not.toContain(reply.matchSetup.battlefield.base64Png);
  expect(manageGameSessionInputSchema.safeParse({...args,battlefield:{...battlefield,bytecodeB64:"stale"}}).success).toBe(false);
  expect(manageGameSessionInputSchema.safeParse({...args,operation:"inspect_state"}).success).toBe(false);
  expect((await prepareBattlefield(owner,{manifestPath})).battlefield.bytecodeB64).toBeUndefined();
  mockFiles.set("artist/battlefield.png",await png(300,300));
  await expect(prepareBattlefield(owner,battlefield)).rejects.toThrow(/artwork has changed/);
});

test("second-seat art, anchors and program are independently validated and frozen", async () => {
  const primary = await png(512,288);
  const other = await png(320,256);
  const recipe = {seed:1, lora, prompt:"opposite terrace"};
  await saveBoard(owner,layout,primary,recipe);
  const first = JSON.parse(mockFiles.get("artist/battlefield.json")!.toString());
  mockFiles.set("artist/first.png",primary);
  mockFiles.set("artist/first.json",Buffer.from(JSON.stringify({...first,artPath:"/workspace/artifacts/first.png"})));
  const second = await saveBoard(owner,{...layout,width:320,height:256},other,recipe);
  mockFiles.set("artist/reverse.luau",Buffer.from("return {layout=function(c) return {friendly_deck={x=.48}} end}"));
  const request = {manifestPath:"/workspace/artifacts/first.json",opposingView:{
    manifestPath:second.manifestPath,luauPath:"/workspace/artifacts/reverse.luau"}};
  const {battlefield,alternate} = await prepareBattlefield(owner,request);
  expect(battlefield.base64Png).toEqual(primary.toString("base64"));
  expect(battlefield.bytecodeB64).toBeUndefined();
  expect(battlefield.opposingView?.base64Png).toEqual(other.toString("base64"));
  expect(battlefield.opposingView?.bytecodeB64).toBeTruthy();
  expect(alternate?.validation.probes).toBe(64);
  expect(JSON.stringify(battlefield)).not.toContain("/workspace/");
  mockFiles.set("artist/battlefield.png",primary);
  await expect(prepareBattlefield(owner,request)).rejects.toThrow(/artwork has changed/);
});

test.each([
  ["return {layout=function(c) if c.width == 390 then return {friendly_deck={x=2}} end return {} end}", /390 844.*friendly_deck/],
  ["return {slot=function() return {x=.5} end}", /Overlapping minion/],
  ["return {layout=function() while true do end end}", /budget/],
  ["return {slot=function() return {scale=0\/0} end}", /slot must fit/],
  ["return {slot=function(c) c.regions.end_turn.x=1 end}", /readonly/],
])("invalid Luau fails before the Play reply, %s",async (source, error)=>{
  await expect(compileBoardLayout(source as string,512,288,regions)).rejects.toThrow(error as RegExp);
});
