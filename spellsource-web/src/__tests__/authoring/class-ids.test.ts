/** @jest-environment node */
import type { CardsMap, Rfc6902PatchOp } from "../../lib/authoring-types";
import { assignClassIds, authoringClassId } from "../../server/authoring/core/class-ids";
import { applyProjectStatePatches } from "../../server/authoring/core/rfc6902-patch";

const project = "e64728eb-bf80-4ef9-aee2-b70f483dcd9b";
const expected = "8EA11EDD-EF9D-34E4-A5BA-BCF6B87EB0CC";

it("assigns the same Webslinger UUID as the server and patches only class references", () => {
  const cards: CardsMap = {
    class_webslinger: { cardKey: "class_webslinger", cardDesc: { type: "CLASS", heroClass: "CRIMSON" } },
    hero_web: { cardKey: "hero_web", cardDesc: { type: "HERO", heroClass: "CRIMSON" } },
    spell: { cardKey: "spell", cardDesc: { description: "CRIMSON", heroClasses: ["CRIMSON", "BLUE"],
      spell: { class: "DiscoverSpell", cardFilter: { heroClass: "CRIMSON" } } } },
    token: { cardKey: "token", cardDesc: { heroClass: "ANY" } },
  };
  const original = structuredClone(cards);
  const patches: Rfc6902PatchOp[] = [];
  assignClassIds(project, cards, null, patches);
  expect(cards.class_webslinger.cardDesc.heroClass).toBe(expected);
  expect(cards.hero_web.cardDesc.heroClass).toBe(expected);
  expect(cards.spell.cardDesc).toMatchObject({ description: "CRIMSON", heroClasses: [expected, "BLUE"],
    spell: { cardFilter: { heroClass: expected } } });
  expect(cards.token.cardDesc.heroClass).toBe("ANY");
  expect(applyProjectStatePatches({ cardsMap: original, testsMap: {}, encounterSpec: null }, patches).cardsMap).toEqual(cards);
  const repeat: Rfc6902PatchOp[] = [];
  assignClassIds(project, cards, null, repeat);
  expect(repeat).toEqual([]);
  expect(authoringClassId("other", "class_webslinger")).not.toBe(expected);
  expect(authoringClassId(project, "class_other")).not.toBe(expected);
});

it("accepts the local class key as a temporary reference and rejects ambiguous aliases", () => {
  const cards: CardsMap = {
    class_webslinger: { cardKey: "class_webslinger", cardDesc: { type: "CLASS", heroClass: "CLASS_WEBSLINGER" } },
    power: { cardKey: "power", cardDesc: { type: "HERO_POWER", heroClass: "class_webslinger" } },
  };
  assignClassIds(project, cards, null, []);
  expect(cards.power.cardDesc.heroClass).toBe(expected);
  cards.other = { cardKey: "other", cardDesc: { type: "CLASS", heroClass: expected } };
  expect(() => assignClassIds(project, cards, null, [])).toThrow(/own heroClass/);
});
