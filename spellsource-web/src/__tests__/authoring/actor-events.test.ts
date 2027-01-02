/** @jest-environment node */
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {validateVfxCards, validateVfxJson, validateVfxPatches} from "../../server/authoring/vfx-save";
import {actorEventNames} from "../../lib/authoring-types";
import {proposedEffect} from "../../lib/authoring-artwork-proposal";

jest.mock("ai", () => ({tool: (definition: unknown) => definition}));
jest.mock("../../pages/api/art/generate", () => ({}));
jest.mock("../../server/authoring/request-auth", () => ({
  requireAuthoringApiAuth: async () => ({userSub: "owner", accessToken: "test"}),
  parseNextApiJsonBody: (request: {body: unknown}) => request.body,
}));

const hierarchy = {
  schemaVersion: "1.0", effectCategory: "SpellVfx", root: {name: "Burst"}, inlineTextures: [],
  luauScript: {apiVersion: 3, bytecodeB64: "stale",
    source: 'return {plan_launch=function(ctx,p) p:clip("Ash",ctx.source.cast,0) end}',
    proceduralSprites: [{name:"Ash", width:9, height:9, frameCount:4,
      source:readFileSync("skills/spellsource-art/references/ember-cels.luau", "utf8")} ]},
};
const bundle = {actorEvents:{death:{mode:"replace",tag:"Fall",hierarchy}}};
const path = "/cards_map/guard/cardDesc/art/particleHierarchyJson";

test("all actor events accept an authored tag, a plan, or both, and nested programs get independent native coverage", async () => {
  const tags = Object.fromEntries(actorEventNames.map(name => [name, {tag:name}]));
  const raw = JSON.stringify({actorEvents:{...tags,...bundle.actorEvents}});
  const checked = await validateVfxJson(raw, "guard");
  const spec = JSON.parse(checked.hierarchyJson);
  expect(spec.actorEvents.hit).toEqual({tag:"hit",mode:"augment"});
  expect(spec.actorEvents.death).toMatchObject({mode:"replace",tag:"Fall"});
  expect(spec.actorEvents.death.hierarchy.luauScript.bytecodeB64).not.toBe("stale");
  expect(spec.actorEvents.death.hierarchy.inlineTextures[0]).toMatchObject({
    name:"Ash", gridCols:4, pixelsPerUnit:50, framesPerSecond:12, base64Png:expect.stringMatching(/^iVBOR/),
  });
  expect(checked.actorEventValidation?.death).toMatchObject({hooks:["plan_launch"],programs:[
    {name:"Plan",coverage:{covered:expect.any(Number)}},{name:"Ash",coverage:{covered:expect.any(Number)}},
  ]});
  expect((await validateVfxPatches([{op:"add", path, value:raw}]))[0].value).toBe(checked.hierarchyJson);
  expect((await validateVfxJson(checked.hierarchyJson, "guard")).hierarchyJson).toBe(checked.hierarchyJson);
});

test.each([
  {attack:{}}, {attack:{tag:"   "}}, {fall:{tag:"Fall"}}, {hit:{mode:"substitute",tag:"Hit"}},
  {hit:{tag:"Hit",luauScript:{source:"return {}"}}}, {death:{hierarchy:{...hierarchy,...bundle}}},
  {trigger:{hierarchy:{...hierarchy,LuauScript:{}}}}, {death:{hierarchy:{...hierarchy,effectCategory:"OngoingStatus"}}},
  {trigger:{hierarchy:{...hierarchy,luauScript:null}}},
  {attack:{hierarchy:{...hierarchy,luauScript:{apiVersion:2,source:"return {cast=function(e,fx) end}"}}}},
  {heal:{hierarchy:{...hierarchy,luauScript:{apiVersion:3,source:"return {plan_cast=function(ctx,p) end}"}}}},
  {death:{hierarchy:{...hierarchy,inlineTextures:[{name:"Glow",pixelsPerUnit:100,gridCols:1,gridRows:1}]}}},
  {summon:{hierarchy:{...hierarchy,luauScript:{apiVersion:3,bytecodeB64:"discard"}}}},
  {heal:{hierarchy:{...hierarchy,luauScript:{apiVersion:3,source:'return {plan_launch=function(ctx,p) p:clip("Missing",ctx.source.cast,0) end}'}}}},
])("rejects malformed or unbound actor configurations before writes %#", async actorEvents => {
  const value = JSON.stringify({actorEvents});
  await expect(validateVfxPatches([{op:"add",path,value}])).rejects.toThrow(/actorEvents/);
  await expect(validateVfxPatches([{op:"replace",path:"/cards_map/guard",value:{
    cardDesc:{art:{particleHierarchyJson:value}},
  }}])).rejects.toThrow(/actorEvents/);
});

test("one-shot Shuriken and hand-painted sheets survive GraphQL preflight, copy and manifest validation", async () => {
  const { createAuthoringAgentGraphQLSchema } = await import("../../server/authoring/graphql-subgraph");
  const { graphql } = await import("graphql");
  const schema = createAuthoringAgentGraphQLSchema();
  const gqlRes = await graphql({
    schema,
    source:
      "mutation Validate($op: String!, $payloadJson: String!) { mutateAuthoringProjectAction(operation: $op, payloadJson: $payloadJson) }",
    variableValues: {
      op: "validate_vfx",
      payloadJson: JSON.stringify({ cardKey: "guard", hierarchyJson: JSON.stringify(bundle) }),
    },
    contextValue: { auth: { userSub: "owner", accessToken: "test", isGuest: false } },
  });
  expect(gqlRes.errors).toBeUndefined();
  const parsed = JSON.parse(String(gqlRes.data?.mutateAuthoringProjectAction));
  expect(parsed.status).toBe(200);
  const { actorEventValidation, hierarchyJson } = parsed;
  expect(actorEventValidation.death.programs[1].coverage.covered).toBeGreaterThan(0);
  const sheet = JSON.parse(hierarchyJson).actorEvents.death.hierarchy.inlineTextures[0];
  const script = {...hierarchy.luauScript,proceduralSprites:[]};
  const actorEvents = {attack:{hierarchy:{...hierarchy,inlineTextures:[sheet],luauScript:script}},
    heal:{hierarchy:{schemaVersion:"1.0",effectCategory:"SpellVfx",root:{name:"Puff",particleSystem:{main:{loop:false}}}}}};
  const before = JSON.stringify({actorEvents});
  const cardsMap = {guard:{cardDesc:{art:{particleHierarchyJson:before}}}} as unknown as Parameters<typeof validateVfxCards>[0];
  const saved = (await validateVfxCards(cardsMap)).guard.cardDesc.art!.particleHierarchyJson!;
  const copied = await validateVfxPatches([{op:"copy",from:path,path:path.replace("guard","ally")}],
    async()=>({cardsMap,testsMap:{},encounterSpec:null}));
  expect(copied[0].value).toBe(saved);
  expect(JSON.parse(saved).actorEvents.heal.mode).toBe("augment");
  sheet.gridCols = 5;
  await expect(validateVfxJson(JSON.stringify({actorEvents}))).rejects.toThrow(/whole-pixel/);
  await expect(validateVfxJson(JSON.stringify({ActorEvents:bundle.actorEvents}))).rejects.toThrow(/exact field/);
  await expect(validateVfxJson(JSON.stringify({...bundle,inlineTextures:[]}))).rejects.toThrow(/complete hierarchy/);
});

test("checked defender override previews from the sandbox, then saves only the reviewed project edit", async () => {
  const {SpellsourceToolCore} = await import("../../server/authoring/core/tool-core");
  const catalogue = await import("../../server/public-catalogue-card");
  const files = await import("../../server/authoring/user-files");
  const getArtifact = jest.fn().mockResolvedValue({bytes:Buffer.from(JSON.stringify(bundle))});
  const store = jest.spyOn(files,"userUploadStore").mockReturnValue({getArtifact,close:jest.fn()} as unknown as ReturnType<typeof files.userUploadStore>);
  const cards = jest.spyOn(catalogue,"getPublicCatalogue").mockResolvedValue(new Map([
    ["hero",{id:"hero",type:"HERO"}],["attacker",{id:"attacker",type:"MINION",baseAttack:5,baseHp:4}],
  ]));
  const prior = {schemaVersion:"1.0",effectCategory:"SpellVfx",root:{name:"Original"},inlineTextures:[],
    actorEvents:{summon:{tag:"Wake"}}};
  const portrait = {sprite:{named:"Guard"},cardSprite:{named:"Guard portrait"},battlefieldSprite:{named:"Guard body"}};
  const cardDesc = {id:"guard",type:"MINION",baseHp:2,baseAttack:2,art:{...portrait,particleHierarchyJson:JSON.stringify(prior)}};
  const commit = jest.fn().mockResolvedValue({ok:true,revision:{id:"saved"}});
  const authorize = jest.fn().mockResolvedValue(false);
  const core = new SpellsourceToolCore({userSub:"alice",accessToken:"seat",projectId:"project",
    authorizeArtwork:authorize, gqlClient:{commitProjectPatch:commit},
    getHeadState:async()=>({headRevisionId:"old",cardsMap:{guard:{cardDesc}}})} as unknown as ConstructorParameters<typeof SpellsourceToolCore>[0]);
  const args = {cardKey:"guard",hierarchyPath:"/workspace/artifacts/fall.json"};
  const seat = {heroCardId:"hero",hp:25,mana:5,maxMana:5};
  const battlefieldStudy = {turn:12, action:"attack" as const,attackerIndex:0,
    player0:{...seat,handCardIds:[],boardMinions:[{cardId:"attacker"}]},
    player1:{...seat,handCount:0,boardMinions:[{cardId:"guard"}]},
    targets:[{player:1 as const,index:0}]};
  try {
    const checked = await core.buildSpellVfx({...args,validateOnly:true});
    const hierarchySha256 = checked.structured.hierarchySha256 as string;
    expect(hierarchySha256).toMatch(/^[\da-f]{64}$/);
    const preview = {...args,battlefieldStudy,hierarchySha256,previewOnly:true};
    await expect(core.buildSpellVfx({...preview,hierarchySha256:undefined})).rejects.toThrow(/hierarchySha256/);
    await expect(core.buildSpellVfx({...preview,cardKey:"missing"})).rejects.toThrow(/recorded board/);
    const {structured} = await core.buildSpellVfx(preview);
    expect(structured).toMatchObject({kind:"data-vfxPreview",battlefieldStudy:{
      source:{cardId:"attacker"},targetIds:[30],players:[{}, {units:[{sprite:"Guard body"}]}],
    }});
    const position = structured.battlefieldStudy as import("../../lib/battlefield-study").BattlefieldStudy;
    const savedJson = position.players[1].units[0].particleHierarchyJson!;
    const {formatToolResultForModel} = await import("../../server/authoring/tools");
    const returned = formatToolResultForModel(structured);
    expect(returned.value).toContain("actorEventValidation");
    expect(returned.value).not.toContain("bytecodeB64");
    expect(JSON.parse(savedJson)).toMatchObject({root:{name:"Original"},actorEvents:{
      summon:{tag:"Wake"},death:{mode:"replace",tag:"Fall"},
    }});
    expect(authorize).not.toHaveBeenCalled();
    const save = {...args,hierarchySha256};
    const proposal = await core.buildSpellVfx(save);
    const source = "particle effect " + createHash("sha256").update(savedJson).digest("hex").slice(0,12);
    expect(proposedEffect(proposal.structured,{operation:"assign",assignments:[{cardKey:"guard",source}]}))
      .toEqual({cardKey:"guard",source,hierarchy:savedJson});
    expect(commit).not.toHaveBeenCalled();
    authorize.mockResolvedValue(true);
    await core.buildSpellVfx(save);
    expect(commit).toHaveBeenCalledTimes(1);
    const patch = commit.mock.calls[0][0];
    expect(patch.expectedBaseRevisionId).toBe("old");
    expect(patch.patches[0].value.cardDesc.art).toEqual({...portrait,particleHierarchyJson:savedJson});
    expect(cardDesc.art.particleHierarchyJson).toBe(JSON.stringify(prior));
    const summon = Buffer.from(JSON.stringify({actorEvents:{summon:{tag:"Rise"}}}));
    getArtifact.mockResolvedValue({bytes:summon});
    const token = await core.buildSpellVfx({...preview,hierarchySha256:createHash("sha256").update(summon).digest("hex"),
      battlefieldStudy:{...battlefieldStudy,player1:{...battlefieldStudy.player1,boardMinions:[{cardId:"attacker"}]}}});
    expect(token.structured.battlefieldStudy).toMatchObject({summonedActor:{cardId:"guard",sprite:"Guard body",
      particleHierarchyJson:expect.stringContaining("Rise")}});
    getArtifact.mockResolvedValue({bytes:Buffer.from("{}")});
    await expect(core.buildSpellVfx(save)).rejects.toThrow(/changed/);
    expect(commit).toHaveBeenCalledTimes(1);
  } finally {store.mockRestore();cards.mockRestore();}
});

test("an ability can bind the same complete launch plan independently of physical attacks", async () => {
  const raw = JSON.stringify({actorEvents:{
    trigger:{tag:"React"},cast:{mode:"replace",hierarchy},attack:{mode:"augment",tag:"Lunge"},
  }});
  const ready = await validateVfxJson(raw, "minion_fixture");
  const {actorEvents} = JSON.parse(ready.hierarchyJson);
  expect(actorEvents.cast.hierarchy.luauScript.bytecodeB64).toBeTruthy();
  expect(ready.actorEventValidation?.cast?.hooks).toEqual(["plan_launch"]);
  expect(actorEvents.attack.tag).toBe("Lunge");
  expect(actorEvents.trigger.tag).toBe("React");
});
