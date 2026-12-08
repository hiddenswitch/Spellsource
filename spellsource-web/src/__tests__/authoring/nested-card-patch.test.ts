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
