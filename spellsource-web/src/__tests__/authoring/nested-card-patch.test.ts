/** @jest-environment node */
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";

test("a nested spell edit keeps the spell class and applies action edits in order", async () => {
  const client = new AuthoringGraphQLDataClient(
    { userSub: "nested-card-test", accessToken: "" },
    { fetchImpl: async () => { throw new Error("fetch failed"); } }
  );
  const spell = { class: "DrawCardSpell", value: 1, actions: [{ n: 1 }, { n: 2 }] };
  const project = await client.createProject({
    title: "Nested spell", scope: "SINGLE_CARD",
    initialCardsMap: { mage: { cardKey: "mage", cardDesc: { spell } } },
  });
  const path = "/cards_map/mage/cardDesc/spell";
  const result = await client.commitProjectPatch({
    projectId: project.id, expectedBaseRevisionId: project.headRevisionId, summary: "Edit spell",
    patches: [
      { op: "replace", path: path + "/value", value: 2 },
      { op: "add", path: path + "/actions/1", value: { n: 8 } },
      { op: "replace", path: path + "/actions/2/n", value: 3 },
      { op: "remove", path: path + "/actions/0" },
      { op: "add", path: path + "/actions/-", value: { n: 4 } },
    ],
  });
  if (!result.ok) throw new Error("Unexpected revision conflict");
  expect(result.revision.cardsMap.mage.cardDesc.spell).toEqual({
    class: "DrawCardSpell", value: 2, actions: [{ n: 8 }, { n: 3 }, { n: 4 }],
  });
  expect(spell.actions).toEqual([{ n: 1 }, { n: 2 }]);
});

test("restoring a project replaces every editable root without changing the saved revision", async () => {
  const client = new AuthoringGraphQLDataClient(
    {userSub: "restore-project", accessToken: ""},
    {fetchImpl: async () => { throw new Error("fetch failed"); }}
  );
  const project = await client.createProject({
    title: "Restore", scope: "SINGLE_CARD",
    initialCardsMap: {mage: {cardKey: "mage", cardDesc: {baseManaCost: 3}}},
  });
  const target = project.headRevision!;
  const edited = await client.commitProjectPatch({
    projectId: project.id, expectedBaseRevisionId: target.id, summary: "Changes",
    patches: [
      {op:"replace", path:"/cards_map/mage/cardDesc/baseManaCost", value:7},
      {op:"copy", from:"/cards_map/mage", path:"/cards_map/extra"},
      {op:"add", path:"/tests_map/extra", value:{source:"new"}},
      {op:"replace", path:"/encounter_spec", value:{boss:"new"}},
    ],
  });
  if (!edited.ok) throw new Error("Unexpected conflict");
  await expect(client.restoreRevision(project.id, target.id, target, "Stale restore"))
    .resolves.toMatchObject({ok:false, conflict:{actualHeadRevisionId:edited.revision.id}});
  const restored = await client.restoreRevision(project.id, edited.revision.id, target, "Restore");
  if (!restored.ok) throw new Error("Unexpected conflict");
  expect(restored.revision).toMatchObject({
    cardsMap: target.cardsMap, parentRevisionId: edited.revision.id, source:"REVERT",
  });
  expect(restored.revision.cardsMap).toEqual(target.cardsMap);
  expect(restored.revision.testsMap).toEqual({});
  expect(restored.revision.encounterSpec).toBeNull();
  expect(edited.revision.cardsMap.extra.cardDesc.baseManaCost).toBe(7);
});

test("the offline client matches PostgreSQL for the shared project edit sequences", async () => {
  const {readFileSync} = await import("node:fs");
  const {resolve} = await import("node:path");
  const fixture = JSON.parse(readFileSync(resolve(__dirname,
    "../../../../spellsource-server/src/test/resources/workshop-patch.json"),"utf8"));
  const client = new AuthoringGraphQLDataClient({userSub:"shared-fixture",accessToken:""},
    {fetchImpl:async()=>{throw new Error("fetch failed");}});
  const project = await client.createProject({title:"Shared fixture",scope:"SINGLE_CARD",initialCardsMap:{}});
  let head = project.headRevisionId, seed = head;
  for (const step of ["seed","edits","concurrent","restore"]) {
    const result = await client.commitProjectPatch({
      projectId:project.id,expectedBaseRevisionId:step==="concurrent" ? seed : head,
      patches:fixture[step],summary:step,source:step==="restore" ? "REVERT" : "USER_EDIT",
    });
    if (!result.ok) throw new Error("Unexpected conflict");
    head = result.revision.id;
    if (step==="seed") seed = head;
    if (step==="restore" || step==="concurrent") {
      const {cardsMap,testsMap,encounterSpec} = result.revision;
      expect({cardsMap,testsMap,encounterSpec}).toEqual(step==="restore" ? fixture.restored : fixture.expected);
    }
    if (step==="concurrent") for (const patch of fixture.invalid) {
      await expect(client.commitProjectPatch({projectId:project.id,expectedBaseRevisionId:head,
        summary:"invalid",patches:[patch]})).rejects.toThrow();
    }
  }
});

test("whole-card tool patches have identical entry shapes on the wire and in previews", async () => {
  const {cardEntryPatches, applyProjectStatePatches} = await import("../../server/authoring/core/rfc6902-patch");
  const raw = {type:"SPELL", name:"Legacy", baseManaCost:2};
  const patches = [{op:"add" as const, path:"/cards_map/a~1b", value:raw}];
  const state = {cardsMap:{}, encounterSpec:null, testsMap:{}};
  const preview = applyProjectStatePatches(state, patches);
  expect(cardEntryPatches(patches)[0].value).toEqual(preview.cardsMap["a/b"]);
  expect(preview.cardsMap["a/b"]).toEqual({cardKey:"a/b",cardDesc:raw});
  expect(patches[0].value).toEqual(raw);
  expect(() => applyProjectStatePatches(preview,[{op:"remove",path:"/cardsMap/a~1b/cardDesc"}])).toThrow("cardDesc");
  expect(() => cardEntryPatches([{op:"add",path:"/cards_map/b",value:{name:"missing type"}}])).toThrow("cardDesc");
});
