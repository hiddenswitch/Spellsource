import { cardStats } from "../lib/card-stats";

describe("card preview stats", () => {
  it.each([[1, 1], [0, 3], [4, 0]])("shows weapon damage %i and durability %i", (damage, durability) => {
    expect(cardStats({ type: "WEAPON", damage, durability, baseAttack: 9, baseHp: 9 })).toEqual([damage, durability]);
  });

  it("keeps legacy weapon and minion stat fields readable", () => {
    expect(cardStats({ type: "WEAPON", baseAttack: 2, baseHp: 5 })).toEqual([2, 5]);
    expect(cardStats({ type: "MINION", baseAttack: 0, baseHp: 3 })).toEqual([0, 3]);
    expect(cardStats({ type: "SPELL" })).toBeUndefined();
    expect(cardStats({ type: "SPELL", baseAttack: 0, baseHp: 0 })).toBeUndefined();
    expect(cardStats({ type: "HERO_POWER", baseAttack: 0 })).toBeUndefined();
    expect(cardStats({ type: "CLASS", baseAttack: 0, baseHp: 0 })).toBeUndefined();
  });
});
