import type { AuthoringCardDesc } from "../authoring-types";
import { cardStats } from "../card-stats";
import palettes from "./class-palettes.json";

type Color = { r?: number; g?: number; b?: number; a?: number };
export function toRgbaString(color?: Color) {
  if (!color) return undefined;
  const channel = (n = 0) => Math.round(n <= 1 ? n * 255 : n);
  return `rgba(${channel(color.r)},${channel(color.g)},${channel(color.b)},${color.a ?? 1})`;
}

// A catalogue card has no match modifiers. Show its printed damage/healing.
export function previewDescription(text: string, spell: boolean) {
  const plain = text.replace(/([#$]?)\[(\d+)\]/g, "$1$2").replace(/([#$])\{(\d+)\}/g, "$1$2");
  return (spell ? plain.replace(/\$(\d+)/g, "$1") : plain).replace(/#(\d+)/g, "$1");
}

const statusFields = { RUSH: "rush", CHARGE: "charge", WINDFURY: "windfury", DIVINE_SHIELD: "divineShield", POISONOUS: "poisonous", STEALTH: "stealth", TAUNT: "taunt", DEFLECT: "deflect", LIFESTEAL: "lifesteal", DEATHRATTLES: "deathrattles", PERMANENT: "permanent" } as const;
export function handEntity(card: AuthoringCardDesc) {
  const stats = cardStats(card as Parameters<typeof cardStats>[0]);
  const classes = card.heroClasses?.length ? card.heroClasses : [card.heroClass || "ANY"];
  const palette = palettes[classes[0] as keyof typeof palettes] ?? palettes.ANY;
  const color = (key: keyof typeof palette) => {
    const source = (key === "body" ? (card.art?.body as { vertex?: Color })?.vertex : card.art?.[key]) as Color | undefined;
    const hex = palette[key] || palettes.ANY[key];
    const value = (n: number) => Number.parseInt(hex.slice(n, n + 2), 16) / 255;
    const unit = (n: number) => Math.min(1, Math.max(0, n > 1 ? n / 255 : n));
    return source ? { r: unit(source.r ?? 0), g: unit(source.g ?? 0), b: unit(source.b ?? 0), a: unit(source.a ?? 1) } : { r: value(1), g: value(3), b: value(5), a: 1 };
  };
  const spell = card.type === "SPELL" || card.type === "HERO_POWER";
  const named = card.art?.sprite?.named;
  return {
    cardId: card.id || "authoring_preview",
    name: card.name || card.id || "",
    description: previewDescription(card.description || "", spell),
    entityType: "CARD",
    cardType: card.type || "MINION",
    manaCost: card.baseManaCost ?? 0,
    baseManaCost: card.baseManaCost ?? 0,
    ...(stats ? { attack: stats[0], baseAttack: stats[0], hp: stats[1], maxHp: stats[1], baseHp: stats[1] } : {}),
    rarity: ["FREE", "COMMON", "RARE", "EPIC", "LEGENDARY", "ALLIANCE"].includes(card.rarity ?? "") ? card.rarity : "FREE",
    collectible: card.collectible !== false,
    heroClasses: classes,
    tribes: Array.isArray(card.tribes) ? card.tribes : card.race && card.race !== "NONE" ? [card.race] : [],
    ...Object.fromEntries(
      Object.entries(statusFields)
        .filter(([key]) => card.attributes?.[key])
        .map(([, field]) => [field, true])
    ),
    deathrattles: !!(card.deathrattle || card.attributes?.DEATHRATTLES),
    hostsTrigger: !!(card.trigger || card.triggers?.length),
    battlecry: !!card.battlecry,
    art: { primary: color("primary"), secondary: color("secondary"), shadow: color("shadow"), highlight: color("highlight"), body: { vertex: color("body") }, ...(named ? { sprite: { named } } : {}), ...(spell && card.art?.spell ? { spell: card.art.spell } : {}), ...(spell && card.art?.particleHierarchyJson ? { particleHierarchyJson: card.art.particleHierarchyJson } : {}) },
  };
}
