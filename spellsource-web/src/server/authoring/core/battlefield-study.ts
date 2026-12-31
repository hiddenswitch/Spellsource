import {z} from "zod";
import {compilePreviewInputs} from "../luau-vfx-compiler";
import type {AuthoringCardDesc, CardsMap} from "../../../lib/authoring-types";
import type {BattlefieldStudy, StudyCard} from "../../../lib/battlefield-study";
import {getPublicCatalogue} from "../../public-catalogue-card";
import {getBuiltInCatalogueCards} from "./catalogue-loader";

const id = z.string().trim().min(1).max(128);
const life = z.number().int().min(1).max(999);
const lun = z.number().int().min(0).max(20);
const seat = {
  heroCardId: id, hp: life, maxHp: life.default(30), mana: lun, maxMana: lun,
  deckCount: z.number().int().min(0).max(60).default(20),
  deckCardIds: z.array(id).max(60).optional().describe("Unordered printed cards visible from this seat. Repeat IDs for copies. Unspecified slots stay unknown."),
  knownDeckCardIds: z.array(id).max(60).optional().describe("Subset of deckCardIds whose presence the other viewer can prove from history."),
  graveyardCardIds: z.array(id).max(30).optional().describe("Public graveyard faces, oldest first. Include the total in graveyardCount."),
  graveyardCount: z.number().int().min(0).max(30).default(0),
  boardMinions: z.array(z.object({
    cardId: id, attack: z.number().int().min(0).max(999).optional(), hp: life.optional(), maxHp: life.optional(),
  }).strict()).max(7),
};

export const battlefieldStudyInput = z.object({
  action: z.enum(["spell","hero_power","attack"]).optional().describe("The player's action. Spell is the default. Attack uses physical combat, optionally with a checked actorEvents artifact."),
  attackerIndex: z.number().int().min(0).max(6).optional().describe("For attack, the friendly board index. cardKey selects this attacker unless previewing another minion's actorEvents."),
  requiresTarget: z.boolean().optional().describe("Does the player aim? Use false for a self cast, random targets or all enemies. List the resolved recipients in targets."),
  inputLuau: z.string().trim().min(1).max(4096).optional().describe("Preview-only Luau. Return function(ctx) returning a list of source, submit, target, cancel and integer delays in ms. ctx has pov, action, targeted and recipients. See preview-inputs.md."),
  turn: z.number().int().min(1).max(999),
  player0: z.object({...seat, handCardIds: z.array(id).max(9)
    .describe("Other cards in hand. The cast spell is inserted automatically.")}).strict(),
  player1: z.object({...seat, handCount: z.number().int().min(0).max(10),
    handCardIds: z.array(id).max(10).optional()
      .describe("Cards to show only when viewing this recorded position from the opponent's seat. Supply one per hand slot.")}).strict(),
  viewAs: z.enum(["caster", "opponent"]).optional().describe("Initial seat in the recorded battlefield. The player can switch sides."),
  targets: z.array(z.object({
    player: z.union([z.literal(0), z.literal(1)]),
    index: z.number().int().min(-1).max(6).describe("Zero-based boardMinions index, or -1 for that player's hero."),
    exit: z.enum(["return", "discard"]).optional().describe("For a departing unit. A return beyond hand capacity goes to the graveyard."),
  }).strict()).max(14).describe("Ordered recipients after resolving choices and randomness. Use [] for a self cast."),
}).strict().describe("A recorded turn for the Unity player. Supply fitting project or catalogue card IDs, HP and Lun. Requires previewOnly. Supply checked hierarchyPath + hierarchySha256 for spell and hero_power. Never saves or starts a match.");

export async function resolveBattlefieldStudy(
  input: z.infer<typeof battlefieldStudyInput>, source: string, project: CardsMap,
  catalogue?: Map<string, AuthoringCardDesc>
): Promise<BattlefieldStudy> {
  const cards = catalogue ?? await getPublicCatalogue().catch(() => getBuiltInCatalogueCards());
  function face(cardId: string, type?: string): StudyCard {
    const desc = (Object.hasOwn(project, cardId) ? project[cardId]?.cardDesc : undefined) ??
      cards.get(cardId) ?? (cardId === "spell_lunstone" ?
        {name: "Lunstone", type: "SPELL", baseManaCost: 0, description: "Gain 1 Lun this turn."} : undefined);
    if (!desc || (type && desc.type !== type)) throw new Error("Expected a " + (type ?? "known card") + " in the recording. Check " + cardId);
    const named = desc.art?.battlefieldSprite?.named ?? desc.art?.sprite?.named;
    return {
      cardId, name: desc.name ?? cardId, cardType: desc.type ?? "SPELL",
      description: (desc.description ?? "").replace(/\$(?=\d)/g, ""), manaCost: desc.baseManaCost ?? 0,
      ...(named ? {sprite: named} : {}),
      ...(desc.rarity && {rarity: desc.rarity}),
      // Keep bound actor art on the board without copying scripts into hidden hands or deck summaries.
      ...(type === "MINION" && desc.art?.particleHierarchyJson && {particleHierarchyJson: desc.art.particleHierarchyJson}),
      ...(desc.heroPower ? {heroPower: desc.heroPower} : {}),
      ...(desc.type === "MINION" ? {attack: desc.baseAttack ?? 0, hp: desc.baseHp ?? 1} : {}),
    };
  }
  const players = [input.player0, input.player1].map(p => {
    if (p.hp > p.maxHp) throw new Error("A hero cannot have more HP than maxHp.");
    const hero = face(p.heroCardId, "HERO");
    if ((p.deckCardIds?.length ?? 0) > p.deckCount || (p.graveyardCardIds?.length ?? 0) > p.graveyardCount)
      throw new Error("Set deckCount and graveyardCount to include all supplied cards.");
    const remaining = [...(p.deckCardIds ?? [])];
    for (const key of p.knownDeckCardIds ?? []) {
      const index = remaining.indexOf(key);
      if (index < 0) throw new Error("Each knownDeckCardIds copy must occur in deckCardIds.");
      remaining.splice(index, 1);
    }
    const units = p.boardMinions.map(unit => {
      const card = face(unit.cardId, "MINION");
      const maxHp = unit.maxHp ?? card.hp ?? 1;
      const hp = unit.hp ?? maxHp;
      if (hp > maxHp) throw new Error("Set maxHp for a buffed unit.");
      return {...card, hp, maxHp, attack: unit.attack ?? card.attack ?? 0};
    });
    return {
      hero, power: hero.heroPower ? face(hero.heroPower, "HERO_POWER") : undefined,
      units, hp: p.hp, maxHp: p.maxHp, mana: p.mana, maxMana: p.maxMana,
      deckCount: p.deckCount, graveyardCount: p.graveyardCount,
      ...(p.deckCardIds && {deck: [...p.deckCardIds].sort().map(id => face(id))}),
      ...(p.knownDeckCardIds && {knownDeck: [...p.knownDeckCardIds].sort().map(id => face(id))}),
      ...(p.graveyardCardIds && {graveyard: p.graveyardCardIds.map(id => face(id))}),
    };
  });
  const hand = input.player0.handCardIds.map(key => face(key));
  const opponentHand = input.player1.handCardIds?.map(key => face(key));
  if (opponentHand && opponentHand.length !== input.player1.handCount)
    throw new Error("Give the opponent exactly handCount card IDs, or omit handCardIds.");
  const remaining = [10 - hand.length, 10 - input.player1.handCount];
  const departingIds: number[] = [];
  const used = new Set<number>();
  let graveyardTargetId: number | undefined;
  const targetIds = input.targets.map(({player, index, exit}) => {
    if (index >= players[player].units.length || (index < 0 && exit)) throw new Error("Select a unit present on this board.");
    const id = index < 0 ? 2 + 2 * player : 20 + player * 10 + index;
    if (used.has(id)) throw new Error("Select each actor once. Schedule repeated hits in plan_launch.");
    used.add(id);
    if (exit) departingIds.push(id);
    if (exit === "discard" || (exit === "return" && remaining[player]-- <= 0)) {
      if (graveyardTargetId !== undefined) throw new Error("A recording supports one graveyard redirect. For a whole discard wave use each target's graveyard socket.");
      graveyardTargetId = id;
    }
    return id;
  });
  const action = input.action ?? "spell";
  const requiresTarget = input.requiresTarget ?? targetIds.length > 0;
  if (requiresTarget && !targetIds.length) throw new Error("An aimed action needs its chosen target first.");
  let actor: StudyCard;
  if (action === "attack") {
    const attacker = input.attackerIndex == null ? undefined : players[0].units[input.attackerIndex];
    if (!attacker || attacker.cardId !== source || attacker.attack < 1 || !requiresTarget ||
        input.targets.length !== 1 || input.targets[0].player !== 1 || departingIds.length) {
      throw new Error("Select a friendly attacker matching cardKey with positive attack and one opposing defender.");
    }
    actor = attacker;
  } else {
    if (input.attackerIndex != null) throw new Error("Only attacks have an attackerIndex.");
    actor = face(source, action === "spell" ? "SPELL" : "HERO_POWER");
    if (action === "hero_power" && players[0].power?.cardId !== source)
      throw new Error("Choose a hero with that hero power.");
  }
  const inputs = input.inputLuau && await compilePreviewInputs(input.inputLuau, action, requiresTarget, targetIds.length);
  return {version: 1, turn: input.turn, source: actor, players, hand,
    action, requiresTarget, ...(input.attackerIndex != null ? {attackerIndex:input.attackerIndex} : {}),
    ...(inputs ? {inputs} : {}),
    handCount: input.player1.handCount, targetIds, graveyardTargetId,
    ...(departingIds.length ? {departingIds} : {}),
    ...(input.viewAs ? {viewAs: input.viewAs} : {}),
    ...(opponentHand ? {opponentHand} : {})};
}
