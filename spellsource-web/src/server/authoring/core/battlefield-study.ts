import {z} from "zod";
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
  graveyardCount: z.number().int().min(0).max(30).default(0),
  boardMinions: z.array(z.object({
    cardId: id, attack: z.number().int().min(0).max(999).optional(), hp: life.optional(), maxHp: life.optional(),
  }).strict()).max(7),
};

export const battlefieldStudyInput = z.object({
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
}).strict().describe("A recorded turn for the Unity player. Supply fitting project or catalogue card IDs, HP and Lun. Requires previewOnly and checked hierarchyPath + hierarchySha256. Never saves or starts a match.");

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
      ...(desc.heroPower ? {heroPower: desc.heroPower} : {}),
      ...(desc.type === "MINION" ? {attack: desc.baseAttack ?? 0, hp: desc.baseHp ?? 1} : {}),
    };
  }
  const players = [input.player0, input.player1].map(p => {
    if (p.hp > p.maxHp) throw new Error("A hero cannot have more HP than maxHp.");
    const hero = face(p.heroCardId, "HERO");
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
  return {version: 1, turn: input.turn, source: face(source, "SPELL"), players, hand,
    handCount: input.player1.handCount, targetIds, graveyardTargetId,
    ...(departingIds.length ? {departingIds} : {}),
    ...(input.viewAs ? {viewAs: input.viewAs} : {}),
    ...(opponentHand ? {opponentHand} : {})};
}
