import { communityDeckInput, deckChanges, inventoryCardIds } from "../../lib/constructed-decks";

test("inventory expands copy counts and older individual rows", () => {
  expect(inventoryCardIds({
    id: "deck", name: "Test", format: "Custom", heroClass: "test", isStandardDeck: false,
    inventory: [{ cardId: "a", count: 0 }, { cardId: "a", count: 1 }, { entity: { cardId: "b" }, count: 2 }],
  })).toEqual(["a", "a", "b", "b"]);
});

test("only changed copies are sent when a deck is saved", () => {
  expect(deckChanges(["a", "a", "b"], ["b", "a", "c", "c"])).toEqual({ pullAllCardIds: ["a"], pushCardIds: ["c", "c"] });
  expect(deckChanges(["b", "a"], ["a", "b"])).toEqual({});
});

test("imports use the exact class ID and reject malformed card lines", () => {
  const id = "ABCDEF12-3456-7890-ABCD-1234567890AB";
  const classes = { [id]: "Webslinger" };
  const header = "### Spider\r\n# Class: webslinger\r\n";
  expect(communityDeckInput(header + "2X Alley Lookout", classes)).toBe("### Spider\nClass: " + id + "\n2x Alley Lookout");
  expect(() => communityDeckInput(header + "Alley Lookout", classes)).toThrow("Use a count");
});
