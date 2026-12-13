import type { CardDesc } from "../__generated__/spellsource-game";

type StatFields = Partial<Pick<CardDesc, "type" | "baseAttack" | "baseHp" | "damage" | "durability">>;

export function cardStats(card: StatFields): [number, number] | undefined {
  if (card.type === "SPELL" || card.type === "HERO_POWER" || card.type === "CLASS") return undefined;
  const attack = card.type === "WEAPON" ? card.damage ?? card.baseAttack : card.baseAttack;
  const health = card.type === "WEAPON" ? card.durability ?? card.baseHp : card.baseHp;
  if (attack == null && health == null) return undefined;
  return [attack ?? 0, health ?? 0];
}
