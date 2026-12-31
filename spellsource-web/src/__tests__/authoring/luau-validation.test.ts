/** @jest-environment node */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileLuauVfxScript } from "../../server/authoring/luau-vfx-compiler";
import { validateStatusVisualJson, validateVfxJson, validateVfxPatches } from "../../server/authoring/vfx-save";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { listSpellsourceSkillsCatalog, readSpellsourceSkillFile } from "../../server/mastra/skills-catalog";
import { summarizeLuauValidation } from "../../lib/luau-validation";

const program = [
  'return { impact = function(e, fx)',
  '  if e.target.card_id == "hero_probe_special" then',
  '    fx.play_anim("target", "Dodge")',
  '  else',
  '    fx.play_anim("target", "Hit")',
  '  end',
  'end }',
].join("\n");
const hierarchy = (source: string, bytecodeB64 = "stale") => JSON.stringify({
  effectCategory: "SpellVfx", root: { name: "Hit" }, inlineTextures: [],
  luauScript: { apiVersion: 2, source, bytecodeB64 },
});
const path = "/cards_map/fire~1ball/cardDesc/art/particleHierarchyJson";

test("line counters measure executed callbacks, optional card probes cover a missed branch and never change shipped bytecode", async () => {
  const { compiled, validation } = await compileLuauVfxScript({source: program});
  const coverage = validation.programs[0].coverage!;
  expect(coverage.missed).toEqual([3]);
  expect(coverage.hits["5"]).toBe(2);
  expect(summarizeLuauValidation(validation)).toMatch(/unreached lines 3/);
  const extra = await compileLuauVfxScript({source: program}, undefined, "hero_probe_special");
  expect(extra.validation.programs[0].coverage).toMatchObject({missed: [], hits: {"3": 2}});
  const binary = process.env.SS_LUAU_CLI_PATH ?? resolve("../native/spellsource-luau/build/linux-x86_64/ss_luau_cli");
  const plain = JSON.parse(execFileSync(binary, ["compile", "-"], {input: program, encoding: "utf8"}));
  expect(plain.bytecodeB64).toBe(compiled.bytecodeB64);
  expect(extra.compiled.bytecodeB64).toBe(plain.bytecodeB64);
});

test("validation checks the actual seed and runs every procedural cel, including imperative programs", async () => {
  const source = 'if frame_idx == 2 then\n canvas.pset("front",0,0,255,255,255,255)\nend';
  const result = await compileLuauVfxScript({proceduralSprites: [{name:"Spark", source, frameCount:3}]});
  expect(result.validation.programs[0].coverage).toMatchObject({missed: [], hits: {"2": 1}});
  await expect(compileLuauVfxScript({source: "return false"})).rejects.toThrow(/hook/);
  await expect(compileLuauVfxScript({source: 'return {cast=function(e) if e.seed==99 then error("seed branch") end end}', seed:99}))
    .rejects.toThrow(/seed branch/);
  await expect(validateVfxJson(hierarchy('return {impact=function(e,fx) fx.play_clip("target","gone") end}')))
    .rejects.toThrow(/Missing Luau clip/);
});

test("probes bind the actual spell identity across direct edits, whole-card revisions and both Luau APIs", async () => {
  const guard = 'function(ctx) if ctx.spell_card_id == "fire/ball" then error("spell branch") end end';
  const script = hierarchy(`return {cast=${guard}}`);
  const entry = {cardDesc: {art: {particleHierarchyJson: script}}};
  await expect(validateVfxJson(script, "other")).resolves.toHaveProperty("validation");
  await expect(validateVfxPatches([{op: "replace", path, value: script}])).rejects.toThrow(/spell branch/);
  await expect(validateVfxPatches([{op: "replace", path: "/cards_map",
    value: {other: entry, "fire/ball": entry}}])).rejects.toThrow(/spell branch/);
  await expect(compileLuauVfxScript({apiVersion: 3, source: `return {plan_launch=${guard}}`},
    undefined, "hero_special", "fire/ball")).rejects.toThrow(/spell branch/);
});

test("copy and move preflight the destination card using the pinned source and preceding edits", async () => {
  const from = "/cards_map/other/cardDesc/art/particleHierarchyJson";
  const script = hierarchy('return {cast=function(e) if e.spell_card_id=="fire/ball" then error("destination") end end}');
  const base = { cardsMap: {other: {cardDesc: {art: {particleHierarchyJson: script}}}} as any,
    testsMap: {}, encounterSpec: null };
  const client = new AuthoringGraphQLDataClient({userSub:"vfx", accessToken:"unused"}, {fetchImpl: jest.fn()});
  jest.spyOn(client, "getProject").mockResolvedValue({revisions:[{...base, id:"r"}]} as any);
  const write = jest.spyOn(client as any,"executeGraphQL").mockRejectedValue(new Error("unexpected write"));
  for (const op of ["copy", "move"] as const) {
    await expect(client.commitProjectPatch({projectId:"p", expectedBaseRevisionId:"r", summary:"transfer",
      patches:[{op, from, path}]})).rejects.toThrow(/destination/);
  }
  expect(write).not.toHaveBeenCalled();
  const edits = await validateVfxPatches([{op:"replace", path:from, value:hierarchy(program)},
    {op:"move", from, path}], async () => base);
  expect(edits.slice(1)).toEqual([{op:"remove", path:from}, {op:"add", path, value:edits[0].value}]);
  expect(JSON.parse(edits[2].value as string).luauScript.bytecodeB64).not.toBe("stale");
});

test("coverage and editable examples are available to skill readers", () => {
  const art = listSpellsourceSkillsCatalog().find(skill => skill.name === "spellsource-art")!;
  for (const name of ["classic-arc", "ember-recall", "ember-cels", "rim-light", "glint-cels"]) {
    expect(art.references).toContain(name + ".luau");
    expect(readSpellsourceSkillFile(art.name, "references/" + name + ".luau")).toMatchObject({
      mimeType: "text/plain", content: readFileSync(art.skillDir + "/references/" + name + ".luau", "utf8"),
    });
  }
});

test("status companions run against both mask sizes at tick zero and cannot supply unchecked bytecode", async () => {
  const source = [
    'return function()',
    '  assert(tick == 0 and seed == 1963)',
    '  if width > 20 then',
    '    canvas.pset("front", 2, 2, 255, 128, 0, 255)',
    '  end',
    'end',
  ].join("\n");
  const raw = JSON.stringify({luauCompanion: {source, bytecodeB64: "stale"}});
  const {statusVisualJson, validation} = await validateStatusVisualJson(raw);
  expect(validation?.programs[0].coverage).toMatchObject({hits: {"2": 2, "4": 1}, missed: []});
  expect(JSON.parse(statusVisualJson).luauCompanion.bytecodeB64).not.toEqual("stale");
  const path = "/cards_map/a/cardDesc/art/statusVisualJson";
  await expect(validateVfxPatches([{op:"add",path,value:raw}])).resolves.toEqual([{op:"add",path,value:statusVisualJson}]);
  const invalid = JSON.stringify({luauCompanion:{source:'if height>60 then error("tall mask") end'}});
  await expect(validateVfxPatches([{op:"replace",path:"/cards_map/a/cardDesc/art",value:{statusVisualJson:invalid}}]))
    .rejects.toThrow(/tall mask/);
  await expect(validateStatusVisualJson('{"luauCompanion":{"bytecodeB64":"stale"}}')).rejects.toThrow(/source/);
});

test("preflight and outgoing patches regenerate stale bytecode without changing the caller's draft", async () => {
  const value = hierarchy(program);
  const {hierarchyJson, validation} = await validateVfxJson(value);
  expect(validation?.programs[0].coverage?.missed).toEqual([3]);
  expect(JSON.parse(hierarchyJson).luauScript.bytecodeB64).not.toBe("stale");
  const edits = [{op: "add" as const, path, value}, {op: "replace" as const, path: "/cardsMap/test/cardDesc/art", value: {particleHierarchyJson: value}}];
  const converted = await validateVfxPatches(edits);
  expect(converted[0].value).toBe(hierarchyJson);
  expect(converted[1].value).toMatchObject({particleHierarchyJson: hierarchyJson});
  expect(edits[0].value).toBe(value);
  await expect(validateVfxPatches([{op:"copy",from:"/cards_map/other/cardDesc/description",path}])).rejects.toThrow(/validate/);
});

test("bad script patches, proposed cards, initial revisions and snapshots fail before a mutation or fallback save", async () => {
  const client = new AuthoringGraphQLDataClient({userSub: "vfx", accessToken: "unused"}, {fetchImpl: jest.fn()});
  const gql = jest.spyOn(client as any,"executeGraphQL").mockRejectedValue(new Error("unexpected write"));
  const base = {projectId:"p", expectedBaseRevisionId:"r", summary:"save"};
  const bad = hierarchy('return { cast = function() error("bad cast") end }');
  const cards = {one:{cardDesc:{art:{particleHierarchyJson:bad}}}} as any;
  await expect(client.commitProjectPatch({...base, patches:[{op:"replace", path, value:bad}]})).rejects.toThrow(/bad cast/);
  await expect(client.commitProjectPatch({...base, patches:[], proposedCardsMap:cards})).rejects.toThrow(/bad cast/);
  await expect(client.commitProjectPatch({...base, patches:[{op:"replace",path:"/cards_map",value:cards}]})).rejects.toThrow(/bad cast/);
  await expect(client.createProject({title:"script",scope:"SINGLE_CARD",initialCardsMap:cards})).rejects.toThrow(/bad cast/);
  await expect(client.saveAuthoringSnapshot({projectId:"p",pinnedRevisionId:"r",label:"capture",cardsManifestJson:cards})).rejects.toThrow(/bad cast/);
  await expect(validateVfxJson(hierarchy(""))).rejects.toThrow(/source/);
  expect(gql).not.toHaveBeenCalled();
});

jest.mock("../../server/authoring/request-auth", () => ({
  requireAuthoringApiAuth: async () => ({userSub: "owner", accessToken: "test"}),
  parseNextApiJsonBody: (request: {body: unknown}) => request.body,
}));

test("the authenticated editor preflight and commit GraphQL mutations expose validation errors without a project mutation", async () => {
  const { createAuthoringAgentGraphQLSchema } = await import("../../server/authoring/graphql-subgraph");
  const { graphql } = await import("graphql");
  const schema = createAuthoringAgentGraphQLSchema();
  const auth = { userSub: "owner", accessToken: "test", isGuest: false };

  const runValidate = async (payload: Record<string, unknown>) => {
    const res = await graphql({
      schema,
      source:
        "mutation Validate($op: String!, $payloadJson: String!) { mutateAuthoringProjectAction(operation: $op, payloadJson: $payloadJson) }",
      variableValues: { op: "validate_vfx", payloadJson: JSON.stringify(payload) },
      contextValue: { auth },
    });
    expect(res.errors).toBeUndefined();
    const parsed = JSON.parse(String(res.data?.mutateAuthoringProjectAction));
    return { code: parsed.status, ...parsed };
  };

  const preflight = await runValidate({ hierarchyJson: hierarchy(program) });
  expect(preflight.code).toEqual(200);
  expect(preflight.validation.programs[0].coverage.missed).toEqual([3]);
  expect(JSON.parse(preflight.hierarchyJson).luauScript.bytecodeB64).not.toEqual("stale");
  const status = await runValidate({
    statusVisualJson: JSON.stringify({
      luauCompanion: { source: 'canvas.pset("front", 0, 0, 255, 0, 0, 255)' },
    }),
  });
  expect(status.code).toEqual(200);
  expect(status.validation.programs[0].coverage.hits["1"]).toBe(2);
  const invalid = hierarchy("return { imapct = function() end }");
  const errors = await runValidate({ hierarchyJson: invalid });
  expect(errors).toMatchObject({ code: 422, error: expect.stringMatching(/hook/i) });

  const commitRes = await graphql({
    schema,
    source:
      "mutation Commit($input: CommitAuthoringProjectPatchInput!) { commitAuthoringProjectPatch(input: $input) { ok } }",
    variableValues: {
      input: {
        projectId: "p",
        expectedBaseRevisionId: "r",
        patchesJson: JSON.stringify([{ op: "replace", path, value: invalid }]),
      },
    },
    contextValue: { auth },
  });
  expect(commitRes.errors?.[0]?.message).toBe(errors.error);
});

test("the API probes battlefield points, silk travel and bounded concealment before saving", async () => {
  const source = `return {plan_launch=function(ctx,p)
    local s,t=ctx.source,ctx.targets[1]
    local hit=p:strand("#fff1bf", t.destination, t.center, 2, 4, 7, 6, 12)
    p:contact(t,hit)
    p:conceal(t,hit+3,10)
    p:strand("#ffd87f", s.drop, s.hero, 0, 4, 1, 3, 4)
    p:strand("#ffce28", t.crown, s.opposing_hero, hit, 4, 2, 1, -5)
  end}`;
  const probe = (source: string) => compileLuauVfxScript({apiVersion: 3, source});
  const result = await probe(source);
  expect(result.validation.programs[0].coverage?.missed).toEqual([]);
  await expect(probe(source.replace("p:conceal(t", "p:conceal(s"))).rejects.toThrow(/conceal/i);
  await expect(probe(source.replace("hit+3,10", "hit+3,72"))).rejects.toThrow(/six seconds/);
  await expect(probe(source.replace("local hit=", "s.drop.x = 2\n    local hit="))).rejects.toThrow(/read.?only/i);
});
