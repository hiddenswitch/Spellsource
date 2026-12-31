export interface StudyCard {
  cardId: string;
  name: string;
  description: string;
  manaCost: number;
  cardType: string;
  rarity?: string;
  sprite?: string;
  particleHierarchyJson?: string;
  heroPower?: string;
  attack?: number;
  hp?: number;
}

// Only these semantic commands and integer milliseconds cross into the player.
export type PreviewInput = "source" | "target" | "submit" | "cancel" | number;

export interface BattlefieldStudy {
  action?: "spell" | "hero_power" | "attack";
  attackerIndex?: number;
  requiresTarget?: boolean;
  inputs?: {friend: PreviewInput[]; opponent: PreviewInput[]; coverage?: unknown};
  version: 1;
  turn: number;
  source: StudyCard;
  /** Applied only when this printing actually enters play during the recording. */
  summonedActor?: {cardId: string; particleHierarchyJson: string; sprite?: string};
  players: Array<{
    hero: StudyCard;
    power?: StudyCard;
    units: Array<StudyCard & {hp: number; maxHp: number; attack: number}>;
    hp: number;
    maxHp: number;
    mana: number;
    maxMana: number;
    deckCount: number;
    graveyardCount: number;
    deck?: StudyCard[];
    knownDeck?: StudyCard[];
    graveyard?: StudyCard[];
  }>;
  hand: StudyCard[];
  handCount: number;
  opponentHand?: StudyCard[];
  viewAs?: "caster" | "opponent";
  departingIds?: number[];
  targetIds: number[];
  graveyardTargetId?: number;
}

export function isBattlefieldStudy(value: unknown): value is BattlefieldStudy {
  const study = value as Partial<BattlefieldStudy> | undefined;
  return study?.version === 1 && study.players?.length === 2 && Array.isArray(study.targetIds);
}

type Fixture = typeof import("./approved-actor-cast-battlefield.json");

// Materialize only the recorded turn. No editor actors, hidden deck identities or unrelated legal actions.
/** Only send position data. The engine loads card rules from the authorized project. */
export function combatScenario(study: BattlefieldStudy) {
  const index = study.targetIds[0] === 4 ? -1 : study.targetIds[0] - 30;
  if (study.action !== "attack" || study.attackerIndex == null || study.targetIds.length !== 1 ||
    !study.players[0].units[study.attackerIndex] || (study.targetIds[0] !== 4 && !study.players[1].units[index])) {
    throw new Error("Choose one attacker and one opposing character.");
  }
  const ids = (cards?: StudyCard[]) => cards?.map(card => card.cardId) ?? [];
  const player = (seat: number) => {
    const p = study.players[seat];
    return {
      heroCardId: p.hero.cardId, heroPowerCardId: p.power?.cardId, hp: p.hp, maxHp: p.maxHp,
      mana: p.mana, maxMana: p.maxMana,
      boardMinions: p.units.map(({cardId, attack, hp, maxHp}) => ({cardId, attack, hp, maxHp})),
      handCardIds: ids(seat === 0 ? study.hand : study.opponentHand),
      deckCardIds: ids(p.deck), graveyardCardIds: ids(p.graveyard),
    };
  };
  return {
    turn: study.turn, attackerIndex: study.attackerIndex, target: {player: 1, index},
    player0: player(0), player1: player(1),
  };
}

export function stageBattlefieldStudy(
  message: Fixture,
  study: BattlefieldStudy,
  options?: { takeEpoch?: number }
) {
  type Entity = Omit<Fixture["gameState"]["entities"][number], "art"> & {
    art?: {sprite?: {named: string}; particleHierarchyJson?: string};
  };
  const state: {turnNumber: number; entities: Entity[]} = message.gameState;
  const seed = state.entities;
  const copy = (id: number) => ({...seed.find(e => e.id === id)!});
  const source = copy(9);
  const back = copy(14);
  const unit = copy(17);
  const face = (card: StudyCard) => ({
    name: card.name, cardId: card.cardId, cardType: card.cardType, description: card.description,
    manaCost: card.manaCost, baseManaCost: card.manaCost, rarity: card.rarity ?? "FREE",
    ...(card.attack != null ? {attack: card.attack, baseAttack: card.attack} : {}),
    ...(card.hp != null ? {hp: card.hp, maxHp: card.hp, baseHp: card.hp} : {}),
    art: card.sprite || card.particleHierarchyJson ? {
      ...(card.sprite && {sprite: {named: card.sprite}}),
      ...(card.particleHierarchyJson && {particleHierarchyJson: card.particleHierarchyJson}),
    } : undefined,
  });
  const reversed = study.viewAs === "opponent";
  message.localPlayerId = reversed ? 1 : 0;
  message.gameState.isLocalPlayerTurn = !reversed;
  state.turnNumber = study.turn;
  const kind = study.action ?? "spell";
  const unitEpoch =
    kind !== "attack" && options?.takeEpoch && options.takeEpoch > 0
      ? ((options.takeEpoch % 500) + 1) * 1000
      : 0;
  const remapUnitId = (id: number) =>
    unitEpoch && id >= 20 && id < 40 ? id + unitEpoch : id;
  const sourceId = kind === "attack" ? 20 + study.attackerIndex! : kind === "hero_power" ? 3 : 9;
  state.entities = kind === "spell" ? [{...source, ...face(study.source), art: source.art}] : [];
  for (const [owner, p] of study.players.entries()) {
    const mana = {mana: p.mana, maxMana: p.maxMana};
    const heroId = 2 + owner * 2;
    state.entities.push({...copy(owner), ...mana},
      {...copy(heroId), ...face(p.hero), ...mana, hp: p.hp, maxHp: p.maxHp, baseHp: p.maxHp});
    const power = copy(heroId + 1);
    if (owner === 0 && kind === "hero_power") state.entities.push({...power, ...face(study.source), art: source.art});
    else state.entities.push(p.power ? {...power, ...face(p.power)} : power);
    p.units.forEach((card, index) => {
      state.entities.push({...unit, ...face(card), id: remapUnitId(20 + 10 * owner + index), owner, playable: owner === 0,
        hp: card.hp, maxHp: card.maxHp, baseHp: card.maxHp, attack: card.attack, baseAttack: card.attack,
        location: {zone: "BATTLEFIELD", index, player: owner}});
    });
    const backs = (zone: string, start: number, count: number) => {
      for (let index = 0; index < count; index++) {
        const card = zone === "GRAVEYARD" && p.graveyard?.[index];
        state.entities.push({...back, ...(card ? face(card) : {}), id: start + index, owner, location: {zone, player: owner, index}});
      }
    };
    // Mirror the server's viewer-specific inventory. No face, art, or
    // identity ever belongs on a position-bearing DECK entity.
    backs("DECK", 100 + 100 * owner, p.deckCount);
    const visible = owner === message.localPlayerId ? p.deck : p.knownDeck;
    visible?.forEach((card, i) => state.entities.push({...back, ...face(card),
      id: -1000000 - 100 * owner - i, owner, location: {zone: "NONE", player: owner, index: -1}}));
    backs("GRAVEYARD", 300 + 100 * owner, p.graveyardCount);
    if (owner === 1) {
      if (!reversed) backs("HAND", 60, study.handCount);
      else {
        // The study is synthetic. An older recording contains only a count for
        // this seat. Use its own cast of characters to fill unspecified slots.
        const examples = [...study.hand, ...p.units, ...study.players[0].units];
        for (let index = 0; index < study.handCount; index++) {
          const card = study.opponentHand?.[index] ?? examples[index % examples.length];
          state.entities.push({...back, ...(card ? face(card) : {}), owner, id: 60 + index,
            location: {zone: "HAND", player: owner, index}});
        }
      }
    }
  }
  study.hand.forEach((card, i) => state.entities.push({...source, ...face(card),
    id: 40 + i, playable: card.manaCost <= study.players[0].mana, location: {zone: "HAND", player: 0, index: i + Number(kind === "spell")}}));
  const type = kind === "attack" ? "PHYSICAL_ATTACK" : kind === "hero_power" ? "HERO_POWER" : "SPELL";
  const action = message.actions.all.find(a => a.actionType === type)!;
  message.actions.all = [{...action, sourceId, targetKeyToActions: study.targetIds.map((target, i) =>
    ({target: remapUnitId(target), action: 8 + i, friendlyBattlefieldIndex: 0}))}];
  return {sourceId, requiresTarget: study.requiresTarget,
    inputs: reversed ? study.inputs?.opponent : study.inputs?.friend, multiTarget: study.targetIds.length > 1, untargeted: study.targetIds.length === 0,
    graveyardTargetId: study.graveyardTargetId != null ? remapUnitId(study.graveyardTargetId) : undefined,
    departingIds: study.departingIds?.map(remapUnitId)};
}
