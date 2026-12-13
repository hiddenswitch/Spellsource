import crowd from "./fixtures/09_board_7v7_overload_999plus.json";

// Both players have the maximum board and a populated graveyard. Only the
// local hand changes so the same battlefield can be compared at every size.
export function fullBoard(handSize: number) {
  const cards = crowd.gameState.entities.filter((e) => e.owner === 0 && e.location.zone === "HAND");
  const lunstone = {
    id: cards[0].id,
    owner: 0,
    location: cards[0].location,
    entityType: "CARD",
    cardType: "SPELL",
    cardId: "spell_lunstone",
    name: "Lunstone",
    description: "Gain 1 Lun this turn.",
    rarity: "FREE",
    manaCost: 0,
    baseManaCost: 0,
    heroClasses: ["ANY"],
    playable: true,
    collectible: false,
    // Deliberately omit art. Exercise the client's own fallback for the starting spell.
  };
  const entities = crowd.gameState.entities
    .filter((e) => e.owner !== 0 || e.location.zone !== "HAND" || e.location.index < handSize)
    .map((e) => {
      if (e.id === lunstone.id) return lunstone;
      // With seven friendly minions there is no free summon slot.
      if (e.owner === 0 && e.location.zone === "HAND" && e.cardType === "MINION") return { ...e, playable: false };
      return e;
    });
  let nextId = Math.max(...entities.map((e) => e.id)) + 1;
  const graveyards = [0, 1].flatMap((owner) =>
    cards.map((card, index) => ({
      ...card,
      id: nextId++,
      owner,
      playable: false,
      location: { player: owner, zone: "GRAVEYARD", index },
    }))
  );
  const all = crowd.actions.all
    .flatMap((action) => {
      const source = entities.find((e) => e.id === action.sourceId);
      if (!source || (source.location.zone === "HAND" && !source.playable)) return [];
      return [source.id === lunstone.id ? { ...action, actionType: "SPELL", description: "Play Lunstone" } : action];
    })
    .map((a, action) => ({ ...a, action }));
  return { ...crowd, previewHandDrag: true, gameState: { ...crowd.gameState, entities: [...entities, ...graveyards] }, actions: { ...crowd.actions, all } };
}
