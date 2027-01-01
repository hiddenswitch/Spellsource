/** @jest-environment node */
import {createHash} from "node:crypto";
import {submitArtPrompt} from "../../pages/api/art/generate";
import {uploadUrl} from "../../lib/authoring-uploads";
import {liveMatchCardArt} from "../../lib/assigned-card-art";
import type {ArtVariationBadgeEntry, CardsMap, GenerationContextJson} from "../../lib/authoring-types";
import {artworkConsentForTurn} from "../../server/authoring/artwork-consent";
import {prepareAssignedArt} from "../../server/authoring/art-proposals";
import {applyProjectStatePatches} from "../../server/authoring/core/rfc6902-patch";
import {SpellsourceToolCore} from "../../server/authoring/core/tool-core";
import type {CommitProjectPatchInput} from "../../server/authoring/graphql-data-client";
import {allocateArtVariationBadges} from "../../server/authoring/stream-buffer";
import {createAuthoringAgentTools, type AuthoringToolExecutionContext} from "../../server/authoring/tools";
import {runComfyGraph} from "../../server/authoring/comfy-tools";

jest.mock("ai", () => ({tool: (definition: unknown) => definition}));
jest.mock("../../pages/api/art/generate", () => ({submitArtPrompt:jest.fn()}));
jest.mock("../../server/native-hand-worker", () => ({}));
jest.mock("../../server/authoring/core/card-png-renderer", () => ({
  renderCardFramePng: async () => undefined, renderVfxPreviewPng: async () => ({base64Data:"",width:1,height:1}),
}));
jest.mock("../../server/comfy-client", () => ({comfyCatalogue: async () => require("./fixtures/comfy-catalogue.json")}));
jest.mock("../../server/authoring/comfy-tools", () => ({
  ...jest.requireActual("../../server/authoring/comfy-tools"), runComfyGraph:jest.fn(),
}));
jest.mock("../../server/authoring/art-proposals", () => ({
  ...jest.requireActual("../../server/authoring/art-proposals"),
  prepareAssignedArt:jest.fn(),
  storePrivateArt: async (_: unknown, bytes: Buffer) => {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    return {sha256, artUrl:"/private/"+sha256};
  },
}));

const heroPower = "hero_power_farm_nest";
const hen = "minion_hen";
const farm = [hen, "minion_goose", "minion_goat", "token_egg", "class_farm", "hero_farmer", "spell_hatch", heroPower];
const hierarchy = {schemaVersion:"1.0", effectCategory:"SpellVfx", inlineTextures:[], root:{name:"Nest"}};
const prompt = {preset:"krea2-pixel" as const, prompt:"a white hen", cardKey:hen};
const picture = (id:string) => ({kind:"pixel_art" as const, bytes:Buffer.from(id), width:64, height:64});
const run = runComfyGraph as jest.MockedFunction<typeof runComfyGraph>;

function workshop(text = "can you create a class called farm animals", published:string[] | null = []) {
  let id = "r0";
  let generationContext: GenerationContextJson = {nextSeriesIndex:0,badges:{}};
  let cardsMap: CardsMap = Object.fromEntries(farm.map(cardKey => [cardKey, {
    cardKey, cardDesc:{id:cardKey,name:cardKey,type:cardKey === heroPower ? "HERO_POWER" : cardKey.startsWith("spell_") ? "SPELL" : "MINION", description:"Keep this."},
  }]));
  const revisions: CardsMap[] = [];
  const commit = jest.fn(async (input: CommitProjectPatchInput) => {
    expect(input.expectedBaseRevisionId).toBe(id);
    // Replay the actual operations, as the server does, ignoring proposedCardsMap.
    cardsMap = applyProjectStatePatches({cardsMap, testsMap:{}, encounterSpec:null}, input.patches).cardsMap;
    revisions.push(cardsMap);
    id = "r"+revisions.length;
    return {ok:true, revision:{id, cardsMap}};
  });
  const history = jest.fn(async()=>undefined);
  const publication = jest.fn(async () => {
    if (!published) throw new Error("offline");
    return new Set(published);
  });
  const registerArtAsset = jest.fn();
  const ctx = {
    projectId:"farm",threadId:"thread",userSub:"author",assistantMessageId:"message",
    authorizeArtwork:artworkConsentForTurn({id:"user",role:"user",parts:[{type:"text",text}]},history),
    getHeadState:async()=>({ownerSub:"author",headRevisionId:id,cardsMap,generationContext}),
    onGenerationContextUpdated:async(next:GenerationContextJson)=>{generationContext=next;},
    quotaManager:{acquireLease:async()=>({release:jest.fn()}),recordUsage:jest.fn()},
    gqlClient:{
      commitProjectPatch:commit, publishedProjectCardKeys:publication, registerArtAsset,
      appendArtSeries:async (_:string,items:Omit<ArtVariationBadgeEntry,"badge">[])=>allocateArtVariationBadges(generationContext,items),
    },
  } as unknown as AuthoringToolExecutionContext;
  return {core:new SpellsourceToolCore(ctx), tools:createAuthoringAgentTools(ctx),
    revisions, history, commit, publication, registerArtAsset, head:()=>cardsMap};
}

beforeEach(()=>{
  jest.clearAllMocks();
  let job = 0;
  run.mockImplementation(async () => {
    const id = "job"+ ++job;
    return {id, texts:[], pictures:[picture(id)]};
  });
});

test("eight parallel sprites and the Nest cast appear on the revision pinned by Play in the same turn", async()=>{
  const {tools, history, head, revisions, registerArtAsset} = workshop();
  const jobs = farm.map(cardKey => tools.run_comfy_workflow.execute!({...prompt,cardKey},{} as any));
  const effect = tools.build_spell_vfx.execute!({cardKey:heroPower, hierarchySpecOverride:hierarchy} as any,{} as any);
  const play = tools.manage_game_session.execute!({operation:"start_match",mode:"BOT"} as any,{} as any);
  const [images, animation, session] = await Promise.all([Promise.all(jobs),effect,play]);
  expect(session).toMatchObject({matchSetup:{expectedBaseRevisionId:"r9"}});
  expect(revisions).toHaveLength(9);
  expect(animation).toMatchObject({status:"COMMITTED"});
  for (const [i,cardKey] of farm.entries()) {
    const entry = head()[cardKey];
    expect(images[i]).toMatchObject({applied:[{cardKey,artSlot:"sprite"}],notApplied:[]});
    expect(entry.artHash).toMatch(/^[0-9a-f]{64}$/);
    expect(entry.cardDesc).toMatchObject({description:"Keep this.",art:{sprite:{named:`/art/${entry.artHash}.png`}}});
  }
  expect(JSON.parse(head()[heroPower].cardDesc.art!.particleHierarchyJson!)).toMatchObject(hierarchy);
  expect(prepareAssignedArt).toHaveBeenCalledTimes(8);
  expect(history).not.toHaveBeenCalled();
  expect(registerArtAsset).not.toHaveBeenCalled();
});

test("targeted pedestal, face, body, icon and actor event edits coexist on the playable Hen",async()=>{
  const {core,head} = workshop("Do it");
  for (const artSlot of ["sprite","cardSprite","battlefieldSprite","battlefieldCardSprite","statusIcon"] as const) {
    const out = await core.runComfyWorkflow({...prompt,artSlot});
    expect(out.structured).toMatchObject({applied:[{cardKey:hen,artSlot}]});
  }
  await core.buildSpellVfx({cardKey:hen,hierarchySpecOverride:{actorEvents:{death:{tag:"Fall"}}}});
  const art = head()[hen].cardDesc.art!;
  expect(art).not.toHaveProperty("battlefieldCardSprite");
  const pedestal = JSON.parse(art.cardLayoutJson!).baseCardSprite;
  expect(pedestal).toMatch(/^\/art\/[a-f0-9]{64}\.png$/);
  expect(new Set([art.sprite!.named,art.cardSprite!.named,art.battlefieldSprite!.named,art.statusIcon,pedestal]).size).toBe(5);
  expect(JSON.parse(art.particleHierarchyJson!)).toMatchObject({actorEvents:{death:{tag:"Fall"}}});
  expect(liveMatchCardArt(head()[hen])).toMatchObject({
    spriteNamed:art.sprite!.named,cardSpriteNamed:art.cardSprite!.named,battlefieldSpriteNamed:art.battlefieldSprite!.named,
    cardLayoutJson:art.cardLayoutJson,particleHierarchyJson:art.particleHierarchyJson,
  });
});

test("invalid layout or private URL cannot break the other artwork in a live match",()=>{
  const animation = "/art/" + "b".repeat(64) + ".aseprite";
  const art = {sprite:{named:animation},cardSprite:{named:"https://private.invalid/draft"},cardLayoutJson:"{broken"};
  const entry = {cardKey:hen,cardDesc:{id:hen,type:"MINION",name:"Hen",art}} as CardsMap[string];
  expect(liveMatchCardArt(entry)).toMatchObject({
    spriteNamed:animation,cardSpriteNamed:animation,battlefieldSpriteNamed:animation,cardLayoutJson:null,
  });
});

test.each([
  {reason:"published", published:[hen]}, {reason:"unknown", published:null},
  {reason:"missing_card",cardKey:"typo"}, {reason:"preview",previewOnly:true},
  {reason:"preview",text:"Illustrate, but don't apply it."},
  {reason:"alternatives",batchSize:2},
])("preserve generated badges without a revision for $reason",async({published,reason,cardKey=hen,previewOnly,batchSize=1,text})=>{
  const {core,commit} = workshop(text,published);
  run.mockResolvedValueOnce({id:"test",texts:[],pictures:Array.from({length:batchSize},(_,i)=>picture(String(i)))});
  const result = await core.runComfyWorkflow({...prompt,cardKey,previewOnly,batchSize});
  expect(result.structured.items).toHaveLength(batchSize);
  expect(result.structured).toMatchObject({applied:[],notApplied:Array.from({length:batchSize},()=>({reason,cardKey}))});
  expect(commit).not.toHaveBeenCalled();
  expect(prepareAssignedArt).not.toHaveBeenCalled();
});

test("a preview and a concept never replace the card's art", async()=>{
  const {core,commit} = workshop();
  await core.buildSpellVfx({cardKey:heroPower,previewOnly:true,hierarchySpecOverride:hierarchy});
  run.mockResolvedValueOnce({id:"concept",texts:[],pictures:[{...picture("drawing"),kind:"concept_art"}]});
  await core.runComfyWorkflow({...prompt,cardKey:heroPower});
  await core.runComfyWorkflow({...prompt,cardKey:undefined});
  expect(commit).not.toHaveBeenCalled();
});

test("layout-only changes and non-sprite effects use the draft policy even without a PNG", async()=>{
  const art = {cardLayoutJson:'{"preset":"middle_tray"}',vfxProgramJson:'{"revision":2}',
    skinOverridesJson:'{"board":{}}', statusVisualJson:'{"outline":"blue"}', primary:{r:1,g:0,b:0,a:1}};
  const input = {summary:"Art",patches:[{op:"add" as const,path:"/cards_map/minion_hen/cardDesc/art",value:art}]};
  const draft = workshop("Do it");
  await draft.core.patchProjectState(input);
  expect(draft.head()[hen].cardDesc.art).toMatchObject(art);
  const live = workshop("Show the Hen",[hen]);
  const out = await live.core.patchProjectState(input);
  expect(out.structured).toMatchObject({kind:"data-artworkConfirmation",change:{assignments:expect.arrayContaining([
    expect.objectContaining({source:expect.stringMatching(/^card layout /)}),
    expect.objectContaining({source:expect.stringMatching(/^skin overrides /)}),
    expect.objectContaining({source:expect.stringMatching(/^status visual /)}),
    expect.objectContaining({source:expect.stringMatching(/^effect program /)}),
  ])}});
  expect(live.commit).not.toHaveBeenCalled();
});

test("one targeted spell illustration is the default and a mixed set attaches only its draft results",async()=>{
  const {core,head,commit} = workshop("Finish the farm art",[heroPower]);
  const generate = submitArtPrompt as jest.MockedFunction<typeof submitArtPrompt>;
  let n = 0;
  generate.mockImplementation(async () => {
    const sha256 = createHash("sha256").update(String(++n)).digest("hex");
    const url = uploadUrl("author",sha256+"-sprite.png");
    return {status:"COMPLETED" as const,jobId:"render-"+n,urls:[url],items:[{sha256,url,seed:n}]};
  });
  const single = await core.generateCardArtVariations({cardKey:"spell_hatch",purpose:"card_sprite",brief:"a hatching egg"});
  expect(single.structured).toMatchObject({applied:[{cardKey:"spell_hatch"}]});
  expect(generate).toHaveBeenCalledTimes(1);
  await core.runComfyWorkflow({...prompt,artSlot:"battlefieldCardSprite"});
  const set = await core.generateCardSetArt({cards:[{cardKey:hen},{cardKey:heroPower}]});
  expect(generate).toHaveBeenCalledTimes(3);
  expect(set.structured).toMatchObject({applied:[{cardKey:hen}],notApplied:[{cardKey:heroPower,reason:"published"}]});
  expect(head()[heroPower].cardDesc.art).toBeUndefined();
  expect(head()[hen].cardDesc.art?.sprite?.named).toMatch(/^\/art\//);
  await core.generateCardSetArt({cards:[{cardKey:hen}]});
  expect(generate).toHaveBeenCalledTimes(3);
  expect(commit).toHaveBeenCalledTimes(3);
});

test("the outgoing JSON patch removes the obsolete pedestal field and preserves the layout",async()=>{
  const {core,head} = workshop();
  const art = {battlefieldCardSprite:{named:"Nesting Box"},cardLayoutJson:'{"preset":"middle_tray"}'};
  await core.patchProjectState({summary:"Pedestal", patches:[{op:"add",path:"/cards_map/minion_hen/cardDesc/art",value:art}]});
  expect(head()[hen].cardDesc.art).not.toHaveProperty("battlefieldCardSprite");
  expect(JSON.parse(head()[hen].cardDesc.art!.cardLayoutJson!)).toMatchObject({baseCardSprite:"Nesting Box",preset:"middle_tray"});
});
