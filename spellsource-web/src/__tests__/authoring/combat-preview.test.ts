/** @jest-environment node */
import fixture from "../../lib/approved-actor-cast-battlefield.json";
import {stageBattlefieldStudy, type BattlefieldStudy} from "../../lib/battlefield-study";
import {stageResolvedCombat} from "../../lib/combat-preview";

function card(cardId: string, cardType = "MINION") {
  return {cardId, cardType, name: cardId, manaCost: 1, description: "", sprite: cardId + "_art"};
}

function position(viewer = 0, heroTarget = false, unstatedHand = false) {
  const source = {...card("attacker"), hp: 4, maxHp: 4, attack: 3};
  const defender = {...card("defender"), hp: 2, maxHp: 2, attack: 1};
  const study: BattlefieldStudy = {
    version: 1, action: "attack", turn: 5, source, attackerIndex: 0, requiresTarget: true,
    targetIds: [heroTarget ? 4 : 30], viewAs: viewer ? "opponent" : "caster",
    hand: [card("private0")], handCount: 1, opponentHand: unstatedHand ? undefined : [card("private1")],
    players: [0, 1].map(owner => ({
      hero: card("hero" + owner, "HERO"), units: owner ? [defender] : [source],
      hp: 20, maxHp: 30, maxMana: 5, mana: 5, deckCount: 8, graveyardCount: 2,
      deck: [card("deck" + owner), card("seen" + owner)], knownDeck: [card("seen" + owner)],
      graveyard: [card("dead" + owner)],
    })),
  };
  const message = structuredClone(fixture);
  stageBattlefieldStudy(message, study);
  // Proto's default owner, index, player, player-0 ID and localPlayerId are absent.
  const player = {entityType: "PLAYER", location: {zone: "PLAYER"}};
  const archived = {named: "/art/" + "a".repeat(64) + ".png", pivot: "BOTTOM"};
  const art = {sprite: archived, cardSprite: archived, battlefieldSprite: archived, statusVisualJson: "{}"};
  const hero = {art, owner: 1, id: 8, entityType: "HERO", location: {zone: "HERO"}, hp: 18};
  const attacker = {art, id: 13, entityType: "MINION", cardId: source.cardId, location: {zone: "BATTLEFIELD"},
    hp: 4, lifesteal: true, hostsTrigger: true};
  const victim = {art, id: 15, owner: 1, entityType: "MINION", cardId: defender.cardId,
    location: {zone: "BATTLEFIELD"}, divineShield: true, hp: 2};
  const target = heroTarget ? hero : victim;
  const hands = (unstatedHand ? [0] : [0, 1]).map(owner => ({
    owner, id: 101 + owner, entityType: "CARD", location: {zone: "HAND"}, cardId: "private" + owner,
    art,
  }));
  const actors = [player, {...player, owner: 1, id: 1}, ...hands, {id: 12, entityType: "HERO", location: {zone: "HERO"}, hp: 14},
    {id: -900000, entityType: "CARD", location: {zone: "DECK", index: -1}, cardId: "secret-deck-order"},
    {id: -1000000, entityType: "CARD", location: {index: -1}, cardId: "private-inventory"}];
  const pov = viewer ? {localPlayerId: 1} : {};
  const update = (entities: unknown[]) => ({...pov, messageType: "ON_UPDATE",
    gameState: {turnNumber: 1, isLocalPlayerTurn: viewer === 0, entities: [...actors, ...entities]}});
  const event = (e: Record<string, unknown>) => ({...pov, messageType: "ON_GAME_EVENT", event: e});
  const initial = update([attacker, victim, hero]);
  const summon = {...victim, art: {sprite: {named: "Spawned token"}}, id: 20, cardId: "token"};
  const frames = [
    event({eventType: "PHYSICAL_ATTACK", source: attacker, target, id: 7, description: "Lunge", isPowerHistory: true}),
    {...event({eventType: "DAMAGE", source: attacker, targets: [target], value: 3}),
      changes: {ids: [13, target.id, -900000]}, gameState: update([attacker, {...victim, divineShield: undefined}, hero]).gameState},
    event({eventType: "TRIGGER_FIRED", source: victim, targets: [summon, attacker], triggerFired: {triggerSourceId: 15, triggerTargetIds: [20, 13]}}),
    event({eventType: "DESTROY_WILL_QUEUE", destroy: {objects: [{source: {id: -1, cardType: "HERO"}, target: victim, aftermaths: [summon]}]}}),
    event({eventType: "CARD_DRAWN", cardEvent: {showLocal: false, card: hands[1 - viewer]}}),
    update([{...attacker, hp: 3}, {id: 15, owner: 1, entityType: "MINION", cardType: "HERO", location: {zone: "GRAVEYARD"}}, {...hero, hp: 15}, summon,
      {id: 300, entityType: "ENCHANTMENT", host: 20, location: {zone: "ENCHANTMENT"}}]),
  ];
  const raw = {version: 1, sourceId: 13, targetId: target.id, [viewer ? "opponent" : "friend"]: {initial, frames}};
  return {study, message, raw, frames};
}

test.each([0, 1])("seat %i keeps staged gestures, visible cards and deck counts through actual engine changes", viewer => {
  const {message, study, raw} = position(viewer);
  const unchanged = structuredClone(raw);
  const {sourceId, targetId, messages} = stageResolvedCombat(message, study, raw);
  expect([sourceId, targetId]).toEqual([20, 30]);
  expect(message.actions.all[0]).toMatchObject({sourceId, targetKeyToActions: [{target: targetId}]});
  expect(message.gameState.entities.find(e => e.id === sourceId)).toMatchObject({
    lifesteal: true, hostsTrigger: true, art: {sprite: {named: "attacker_art"}},
  });
  expect(message.gameState.entities.find(e => e.id === 4)?.hp).toBe(18);
  expect(message.gameState).toMatchObject({powerHistory: []});
  expect(messages[1].gameState?.powerHistory).toBeUndefined();
  expect(messages.at(-1)!.gameState?.powerHistory).toBeUndefined();
  expect(messages[0].event).toMatchObject({
    eventType: "PHYSICAL_ATTACK", source: {id: 20}, target: {id: 30}, id: 7, description: "Lunge",
    isSourcePlayerLocal: !viewer, isTargetPlayerLocal: !!viewer, isPowerHistory: true,
  });
  expect(messages[1]).toMatchObject({localPlayerId: viewer, changes: {ids: [20, 30, 100]},
    event: {eventType: "DAMAGE", target: {id: 30}, value: 3}});
  expect(messages[1].gameState?.entities.find(e => e.id === 30)?.divineShield).toBeUndefined();
  const end = messages.at(-1)!.gameState!;
  expect(end.turnNumber).toBe(5);
  expect(end.entities.find(e => e.id === 4)?.hp).toBe(15);
  expect(end.entities.find(e => e.id === 30)).toMatchObject({cardId: "defender", cardType: "MINION", location: {zone: "GRAVEYARD"}});
  expect(end.entities.find(e => e.id === 20)?.hp).toBe(3);
  const token = end.entities.find(e => e.cardId === "token")!.id;
  expect(token).not.toBe(20);
  expect(end.entities.find(e => e.entityType === "ENCHANTMENT")?.host).toBe(token);
  expect(messages[2].event).toMatchObject({triggerFired: {triggerSourceId: 30, triggerTargetIds: [token, 20]}});
  expect(messages[3].event?.destroy?.objects[0]).toMatchObject({target: {id: 30}, aftermaths: [{id: token}]});
  expect(new Set(end.entities.map(e => e.id)).size).toBe(end.entities.length);
  expect(end.entities.filter(e => e.location?.zone === "DECK")).toHaveLength(16);
  expect(end.entities.filter(e => e.location?.zone === "HAND")).toHaveLength(2);
  const preview = JSON.stringify({message, messages});
  for (const hidden of ["secret-deck-order", "private-inventory", "private" + (1 - viewer), "deck" + (1 - viewer)])
    expect(preview).not.toContain(hidden);
  for (const visible of ["private" + viewer, "deck" + viewer, "seen0", "seen1", "dead0", "dead1"])
    expect(preview).toContain(visible);
  expect(raw).toEqual(unchanged);
});

test("hero targets use the staged hero ID in every event and state", () => {
  const {message, study, raw} = position(1, true);
  const {targetId, messages} = stageResolvedCombat(message, study, raw);
  expect(targetId).toBe(4);
  expect(messages[1].event?.target?.id).toBe(4);
  expect(messages[1].changes?.ids).toEqual([20, 4, 100]);
});

test.each([0,1])("seat %i attaches a summon override only to the matching visible token", viewer => {
  const {study, message, raw} = position(viewer);
  const particleHierarchyJson = JSON.stringify({actorEvents:{summon:{tag:"Rise"}}});
  study.summonedActor = {cardId:"token", particleHierarchyJson};
  const {messages} = stageResolvedCombat(message,study,raw);
  expect(JSON.stringify(message)).not.toContain("Rise");
  expect(messages[2].event?.targets[0].art).toMatchObject({particleHierarchyJson,sprite:{named:"Spawned token"}});
  const end = messages.at(-1)?.gameState?.entities ?? [];
  expect(end.filter(e=>e.art?.particleHierarchyJson)).toEqual([expect.objectContaining({cardId:"token"})]);
});

test("a mismatched seat, attack or incomplete recording fails before modifying the board", () => {
  const {message, study, raw, frames} = position();
  const initial = structuredClone(message);
  expect(() => stageResolvedCombat(message, study, {...raw, sourceId: 15})).toThrow(/attacker/);
  frames[0].localPlayerId = 1;
  expect(() => stageResolvedCombat(message, study, raw)).toThrow(/seat/);
  frames[0].localPlayerId = 0;
  frames.pop();
  expect(() => stageResolvedCombat(message, study, raw)).toThrow(/incomplete/);
  expect(message).toEqual(initial);
});

test("an unspecified local hand never borrows the opponent's card faces", () => {
  const {message, study, raw} = position(1, false, true);
  const playback = stageResolvedCombat(message, study, raw);
  expect(message.gameState.entities.filter(e => e.location?.zone === "HAND")).toHaveLength(2);
  expect(JSON.stringify({message, playback})).not.toContain("private0");
});

test("a trigger drawing from a hidden deck decrements its count and retires uncertain knowledge", () => {
  const {message, study, raw, frames} = position(1);
  const final = frames.at(-1)!;
  if (!("gameState" in final)) throw new Error("Missing final state.");
  const cards = final.gameState.entities as Array<{id: number}>;
  cards.splice(cards.findIndex(e => e.id === -900000), 1);
  const playback = stageResolvedCombat(message, study, raw);
  const deck = playback.messages.at(-1)!.gameState!.entities.filter(e => e.owner === 0);
  expect(deck.filter(e => e.location?.zone === "DECK")).toHaveLength(7);
  expect(deck.some(e => e.cardId === "seen0")).toBe(false);
});

test.each([0, 1])("seat %i retains local sprites across engine frames, event details and replacements", viewer => {
  const {message, study, raw} = position(viewer);
  const {messages} = stageResolvedCombat(message, study, raw);
  const attackerArt = {
    sprite: {named: "attacker_art", pivot: "BOTTOM"}, battlefieldSprite: {named: "attacker_art", pivot: "BOTTOM"},
    cardSprite: {named: "attacker_art", pivot: "BOTTOM"}, statusVisualJson: "{}",
  };
  expect(message.gameState.entities.find(e => e.id === 20)?.art).toEqual(attackerArt);
  expect(message.gameState.entities.find(e => e.id === 4)?.art?.sprite?.named).toBe("hero1_art");
  expect(messages[0].event?.source?.art).toEqual(attackerArt);
  expect(messages[1].event?.target?.art?.sprite?.named).toBe("defender_art");
  expect(messages[3].event?.destroy?.objects[0].target.art?.sprite?.named).toBe("defender_art");
  const end = messages.at(-1)!.gameState!.entities;
  expect(end.find(e => e.id === 30)?.art?.sprite?.named).toBe("defender_art");
  expect(end.find(e => e.cardId === "token")?.art?.sprite?.named).toBe("Spawned token");
  expect(end.find(e => e.location?.zone === "HAND" && e.owner === viewer)?.art?.sprite?.named).toBe("private" + viewer + "_art");
  expect(JSON.stringify({message, messages})).not.toContain("/art/");
});

test.each([0, 1])("seat %i uses a custom actor program with the real art and never transfers it to the next occupant", viewer => {
  const {study,raw} = position(viewer);
  const particleHierarchyJson = JSON.stringify({actorEvents:{death:{mode:"replace",tag:"Fall"}}});
  delete study.players[1].units[0].sprite;
  study.players[1].units[0].particleHierarchyJson = particleHierarchyJson;
  const message = structuredClone(fixture);
  stageBattlefieldStudy(message, study);
  const {messages} = stageResolvedCombat(message, study, raw);
  const expected = {particleHierarchyJson, sprite: {named:expect.stringMatching(/^\/art\//),pivot:"BOTTOM"}};
  expect(message.gameState.entities.find(e => e.id === 30)?.art).toMatchObject(expected);
  expect(messages[0].event?.target?.art).toMatchObject(expected);
  expect(messages[1].gameState?.entities.find(e => e.id === 30)?.art).toMatchObject(expected);
  const summoned = messages.at(-1)?.gameState?.entities.find(e => e.cardId === "token");
  expect(summoned?.art?.sprite?.named).toBe("Spawned token");
  expect(summoned?.art?.particleHierarchyJson).toBeUndefined();
});
