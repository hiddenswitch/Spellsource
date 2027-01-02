/** @jest-environment node */
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import sharp from "sharp";
import {boardProof, boardLayout, boardPrompt, prepareBattlefield, prepareBoardPreview, readBoardGuide, regionNames, saveBoard} from "../../server/authoring/battlefield-layout";
import {prepareComfyRun, runComfyGraph} from "../../server/authoring/comfy-tools";
import {comfyCatalogue} from "../../server/comfy-client";
import {compileBoardLayout} from "../../server/authoring/luau-vfx-compiler";
import {createAuthoringAgentTools, formatToolResultForModel} from "../../server/authoring/tools";
import {manageGameSessionInputSchema, SpellsourceToolCore} from "../../server/authoring/core/tool-core";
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
  for (const [width,height] of [[480,272],[512,288],[640,368],[320,256],[512,512],[640,640],[960,600],[960,540]]) {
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
  expect(() => prepareComfyRun(preset,catalogue,{...layout,width:960,height:604})).toThrow(/area/);
  const big = prepareComfyRun(preset,catalogue,{...layout,width:640});
  expect(() => prepareComfyRun({workflow:big.graph,images:{ref0:"attached"},outputs:big.outputs},catalogue))
    .toThrow(/latent.width: the limit is 2048/);
  expect(prepareComfyRun({preset:"krea2-pixel-ref",images:{ref0:"attached"}},catalogue).graph.native.inputs.scale).toBe(8);
  for (const bad of [{width:544},{particleSize:5},{workflow:{}},{cardKey:"x"},{backgroundSource:"border" as const}])
    expect(() => prepareComfyRun({...preset,...bad},catalogue,layout)).toThrow(/krea2-battlefield/);
});

test("a 9.216 MP sketch reaches the 4x preset as an unscaled 960 by 600 city layout", async()=>{
  const guide = await png(3840,2400);
  mockFiles.set("artist/arena/colored_sketch.png",guide);
  const record = {...layout,width:960,height:600,sketchSha256:createHash("sha256").update(guide).digest("hex")};
  mockFiles.set("artist/arena/layout.json",Buffer.from(JSON.stringify(record)));
  const input = await readBoardGuide(owner,layoutPath);
  expect(input.ref0).toBe("data:image/png;base64,"+guide.toString("base64"));
  expect(prepareComfyRun(preset,catalogue,input.layout).graph.latent.inputs).toMatchObject({width:3840,height:2400});
  mockFiles.set("artist/arena/layout.json",Buffer.from(JSON.stringify({...record,height:604})));
  await expect(readBoardGuide(owner,layoutPath)).rejects.toThrow(/9,216,000/);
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
  expect(boardLayout.safeParse({...layout,width:513}).success).toBe(true);
  expect(boardLayout.safeParse({...layout,width:8193}).success).toBe(false);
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
  expect(reply.layoutValidation.probes).toBe(120);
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
  expect(alternate?.validation.probes).toBe(120);
  expect(JSON.stringify(battlefield)).not.toContain("/workspace/");
  mockFiles.set("artist/battlefield.png",primary);
  await expect(prepareBattlefield(owner,request)).rejects.toThrow(/artwork has changed/);
});

test.each([
  ["return {layout=function(c) if c.width == 1170 then return {friendly_deck={x=2}} end return {} end}", /1170 2532.*friendly_deck/],
  ["return {slot=function() return {x=.5} end}", /Overlapping minion/],
  ["return {layout=function() while true do end end}", /budget/],
  ["return {slot=function() return {scale=0\/0} end}", /slot must fit/],
  ["return {slot=function(c) c.regions.end_turn.x=1 end}", /readonly/],
])("invalid Luau fails before the Play reply, %s",async (source, error)=>{
  await expect(compileBoardLayout(source as string,512,288,regions)).rejects.toThrow(error as RegExp);
});

test("the layout VM and registration strip use the Unity camera, including a dense portrait", async()=>{
  const {views} = await compileBoardLayout(`return {layout=function(c)
    assert(math.abs(c.viewWidth*c.pixelScale-c.width)<.001 and math.abs(c.viewHeight*c.pixelScale-c.height)<.001)
    return {end_turn={x=.5 + 24/c.viewWidth,width=12/c.viewWidth}}
  end}`,960,600,regions);
  expect(views.map(v=>v.viewHeight)).toEqual([540,384,633,292.5]);
  expect(views[0].row[80]).toBeCloseTo(.5+24/960);
  expect(views[2].row[80]).toBeCloseTo(.5+24/292.5);
  // The desktop sees the middle 960 x 540 texels of a larger painting.
  const artPath="/workspace/artifacts/wide.png";
  const left=await sharp({create:{width:480,height:540,channels:3,background:"#23abf1"}}).png().toBuffer();
  const image=await sharp({create:{width:1920,height:540,channels:3,background:"#3f2b6d"}})
    .composite([{input:left,left:480,top:0}]).png().toBuffer();
  mockFiles.set("artist/wide.png",image);
  const board=await prepareBattlefield(owner,{artPath});
  const proof=await boardProof(board);
  const rgb=await sharp(Buffer.from(proof.base64Data,"base64")).removeAlpha().raw().toBuffer();
  expect(rgb.readUIntBE(3*(4*proof.width+12),3)).toBe(0x23abf1);
  expect(rgb.readUIntBE(3*(4*proof.width+500),3)).toBe(0x3f2b6d);
});

test("private board links recompile only an owned visual recipe and ignore scenario data", async()=>{
  const path="/workspace/artifacts/room/play.json";
  const input = {artPath:"/workspace/artifacts/room/background.png", luauPath:"/workspace/artifacts/room/layout.luau"};
  const art = await png(1024,576);
  mockFiles.set("artist/room/background.png",art);
  mockFiles.set("artist/room/layout.luau",Buffer.from("return {layout=function() return {} end}"));
  mockFiles.set("artist/room/play.json",Buffer.from(JSON.stringify({operation:"start_match",scenario:{seed:2},battlefield:input})));
  const preview = await prepareBoardPreview(owner,path);
  expect(preview.base64Png === art.toString("base64")).toBe(true);
  expect(preview.bytecodeB64!.length).toBeGreaterThan(12);
  expect(preview).not.toHaveProperty("scenario");
  await expect(prepareBoardPreview({userSub:"other"},path)).rejects.toThrow();
  await expect(prepareBoardPreview(owner,path.replace("room",".."))).rejects.toThrow();
  mockFiles.set("artist/room/play.json",Buffer.from(JSON.stringify({battlefield:{...input,bytecodeB64:"invalid"}})));
  await expect(prepareBoardPreview(owner,path)).rejects.toThrow();
});

test("the shipped room script keeps seven distinct feet per rank and native scale across crops", async()=>{
  const source = readFileSync("skills/spellsource-art/references/responsive-room.luau","utf8");
  const {views,probes} = await compileBoardLayout(source,1024,576,regions);
  expect(probes).toBe(120);
  for (const {row,aspect,viewHeight} of views) {
    for (const first of [17,29]) {
      for (let i=0;i<7;i++) {
        const offset=5*(first+i);
        expect(row[offset+4]).toBe(1);
        if (i>0) expect((row[offset]-row[offset-5])*viewHeight*aspect).toBeGreaterThan(30);
      }
    }
    expect(row[4]).toBe(1);
    expect(row[44]).toBe(1);
  }
  expect(views[0].row[33]*views[0].viewHeight).toBeCloseTo(174);
  expect(views[2].row[33]*views[2].viewHeight).toBeCloseTo(92);
});

test("the room keeps its saved guides while the canvas changes ahead of the camera", async()=>{
  const source = readFileSync("skills/spellsource-art/references/responsive-room.luau","utf8");
  await compileBoardLayout(`
    local room = (function() ${source} end)()
    return {layout=function(c)
      for _,size in ipairs({{1170/7,2532/7},{2532/7,1170/7}}) do
        local resizing = {viewWidth=size[1],viewHeight=size[2],regions=c.regions}
        assert(next(room.layout(resizing)) == nil)
        assert(room.slot(resizing, "friendly", 1, 7) == nil)
      end
      assert(room.layout(c).friendly_hero ~= nil)
      return {}
    end}
  `,1024,576,regions);
});

test("board layers freeze uploaded pixels and preserve per-region and per-slot visibility",async()=>{
  const {manifestPath} = await saveBoard(owner, layout, await png(512,288),{seed:1,lora,prompt:"workroom"});
  const artPath = "/workspace/artifacts/back.png", luauPath="/workspace/artifacts/seats.luau";
  const image = await png(24,16,.75);
  mockFiles.set("artist/back.png",image);
  mockFiles.set("artist/seats.luau",Buffer.from(`return {
    layout=function(c) return {friendly_hero={showTile=false},enemy_hero_power={showTile=true},enemy_minion_lane={showTile=false}} end,
    slot=function(c,s,i) if i==2 then return {showTile=true} end end}`));
  const back = {name:"sofa",anchor:"friendly_hero" as const,artPath,order:-8};
  const front = {...back,name:"arm",order:9,x:12,y:-3};
  const request = {manifestPath,luauPath,tiles:{friendly_hero_power:false,friendly_minion_lane:false},billboards:[back,front]};
  const {battlefield,views} = await prepareBattlefield(owner,request);
  const stock = await prepareBattlefield(owner,{...request,placement:"stock"});
  expect(stock.battlefield.placement).toBe("stock");
  expect(stock.views[0].row[0]).not.toBe(views[0].row[0]);
  expect((await boardProof(stock)).base64Data).toMatch(/^iVBOR/);
  expect(battlefield.tiles).toEqual(request.tiles);
  expect(battlefield.billboards?.[0]).toEqual({name:"sofa",anchor:back.anchor,base64Png:image.toString("base64"),order:-8,x:0,y:0});
  expect(JSON.stringify(battlefield)).not.toContain("/workspace/");
  expect(views[0].row.slice(205,213)).toEqual([-1,0,0,1,0,-1,0,1]);
  await expect(prepareBattlefield(owner,{...request,billboards:[back,{...front,order:-8}]})).rejects.toThrow(/unique/);
  await expect(prepareBattlefield(owner,{...request,billboards:[{...back,order:0}]})).rejects.toThrow(/negative/);
  mockFiles.set("artist/back.png",await png(257,12));
  await expect(prepareBattlefield(owner,request)).rejects.toThrow(/256/);
  await expect(compileBoardLayout("return {layout=function() return {enemy_hand={showTile=false}} end}",512,288,regions)).rejects.toThrow(/showTile/);
});

test("Play preserves native, unaligned, high-resolution art independently of the generator",async()=>{
  const artPath = "/workspace/artifacts/large.png";
  const raw = Buffer.alloc(1613*901*3);
  let n = 17;
  for (let i=0;i<raw.length;i++) {n=(Math.imul(1664525,n)+1013904223)>>>0;raw[i]=n>>>24;}
  const image = await sharp(raw,{raw:{width:1613,height:901,channels:3}}).png().toBuffer();
  expect(image.length).toBeGreaterThan(2*1024*1024);
  mockFiles.set("artist/large.png",image);
  const core = new SpellsourceToolCore({...owner, sandboxClient:{
    runWorkspacePython:async()=>({exitCode:0,timedOut:false}),
  }} as never);
  const observation = await core.runWorkspacePython({code:"pass",inspectPng:[artPath]});
  const small = Buffer.from(observation.media![0].base64Data!,"base64");
  expect(small.length).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect(observation.structured.warnings![0]).toContain("1613×901");
  const prepared = await prepareBattlefield(owner,{artPath,tiles:{friendly_minion_lane:false}});
  expect(prepared.battlefield).toMatchObject({width:1613,height:901,placement:"stock"});
  expect(prepared.battlefield.base64Png).toBe(image.toString("base64"));
  expect((await boardProof(prepared)).height).toBe(288);
  mockFiles.set("artist/large.png",await png(8193,18));
  await expect(prepareBattlefield(owner,{artPath})).rejects.toThrow(/8192/);
  mockFiles.set("artist/large.png",await png(1703,744,.5));
  await expect(prepareBattlefield(owner,{artPath})).rejects.toThrow(/opaque/);
});
