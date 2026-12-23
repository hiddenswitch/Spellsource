import {actionFailure} from "../../lib/workshop-client-error";
import React, { useEffect, useMemo, useState } from "react";
import type {
  AuthoringCardDesc,
  AuthoringCardEntry,
  CardsMap,
  RogueEncounterSpec,
} from "../../lib/authoring-types";

export interface RogueEncounterBuilderProps {
  projectId: string;
  headRevisionId: string;
  cardsMap: CardsMap;
  encounterSpec?: RogueEncounterSpec | null;
  onCommitEncounter: (params: {
    cardsMap: CardsMap;
    encounterSpec: RogueEncounterSpec;
    summary: string;
  }) => Promise<void>;
  onLaunchSeededEncounter?: (seed: number) => void;
}

export const HERO_CLASS_OPTIONS = [
  "RUST",
  "RED",
  "BLUE",
  "GREEN",
  "VIOLET",
  "BLACK",
  "GOLD",
  "WHITE",
  "SILVER",
  "ANY",
] as const;

export const ENCOUNTER_LEVEL_PRESETS: Record<
  number,
  { hp: number; bonusMana: number; label: string }
> = {
  1: { hp: 10, bonusMana: 0, label: "Level 1 (10 HP, +0 Starting Lun)" },
  2: { hp: 15, bonusMana: 0, label: "Level 2 (15 HP, +0 Starting Lun)" },
  3: { hp: 20, bonusMana: 1, label: "Level 3 (20 HP, +1 Starting Lun)" },
  4: { hp: 25, bonusMana: 1, label: "Level 4 (25 HP, +1 Starting Lun)" },
  5: { hp: 30, bonusMana: 1, label: "Level 5 (30 HP, +1 Starting Lun)" },
  6: { hp: 40, bonusMana: 2, label: "Level 6 (40 HP, +2 Starting Lun)" },
  7: { hp: 50, bonusMana: 2, label: "Level 7 (50 HP, +2 Starting Lun)" },
  8: { hp: 60, bonusMana: 3, label: "Level 8 (60 HP, +3 Starting Lun)" },
};

export function slugifyCardIdSegment(raw: string, fallback = "custom"): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || fallback;
}

export function createBossHeroCardEntry(params: {
  cardKey?: string;
  name: string;
  hp: number;
  armor: number;
  heroClass: string;
  heroPowerKey?: string;
}): AuthoringCardEntry {
  const slug = slugifyCardIdSegment(params.name, "boss");
  const cardKey = params.cardKey || `hero_boss_${slug}`;
  const hp = Math.max(1, Math.round(params.hp || 30));
  const armor = Math.max(0, Math.round(params.armor || 0));
  return {
    cardKey,
    cardDesc: {
      name: params.name.trim() || "Boss Champion",
      type: "HERO",
      heroClass: params.heroClass || "RUST",
      rarity: "FREE",
      baseManaCost: 0,
      baseHp: hp,
      ...(armor > 0 ? { armor } : {}),
      attributes: {
        MAX_HP: hp,
        ...(armor > 0 ? { ARMOR: armor } : {}),
      },
      ...(params.heroPowerKey ? { heroPower: params.heroPowerKey } : {}),
      collectible: false,
      set: "CUSTOM",
      fileFormatVersion: 1,
    },
  };
}

export function createBossSkillCardEntry(params: {
  cardKey?: string;
  name: string;
  manaCost: number;
  description: string;
  heroClass?: string;
  targetSelection?: string;
  spell?: Record<string, unknown>;
}): AuthoringCardEntry {
  const slug = slugifyCardIdSegment(params.name, "skill");
  const cardKey = params.cardKey || `hero_power_${slug}`;
  const manaCost = Math.max(0, Math.min(10, Math.round(params.manaCost ?? 2)));
  return {
    cardKey,
    cardDesc: {
      name: params.name.trim() || "Boss Skill",
      type: "HERO_POWER",
      heroClass: params.heroClass || "RUST",
      rarity: "FREE",
      baseManaCost: manaCost,
      description: params.description.trim() || "Deal 2 damage to all enemy minions.",
      targetSelection: params.targetSelection || "NONE",
      spell: params.spell ?? {
        class: "DamageSpell",
        target: "ENEMY_MINIONS",
        value: 2,
      },
      collectible: false,
      set: "CUSTOM",
      fileFormatVersion: 1,
    },
  };
}

export function buildEncounterScalingCardEntry(params: {
  cardKey: string;
  level: number;
  overrideHp?: number;
  overrideBonusMana?: number;
  passiveTriggerClass?: string;
  passiveTriggerSpell?: Record<string, unknown>;
}): AuthoringCardEntry {
  const clampedLevel = Math.max(1, Math.min(8, Math.round(params.level || 3)));
  const preset = ENCOUNTER_LEVEL_PRESETS[clampedLevel] ?? ENCOUNTER_LEVEL_PRESETS[3];
  const hp = Math.max(1, Math.round(params.overrideHp ?? preset.hp));
  const bonusMana = Math.max(0, Math.min(10, Math.round(params.overrideBonusMana ?? preset.bonusMana)));

  const initSpells: Record<string, unknown>[] = [
    {
      class: "RemoveCardSpell",
      target: "SELF",
    },
    {
      class: "SetHpSpell",
      target: "FRIENDLY_HERO",
      value: hp,
      name: `Level ${clampedLevel}`,
    },
  ];
  if (bonusMana > 0) {
    initSpells.push({
      class: "ModifyMaxManaSpell",
      value: bonusMana,
    });
  }

  const descParts = [`${hp} HP`, `+${bonusMana} Starting Lun`];
  const cardDesc: AuthoringCardDesc = {
    name: `Level ${clampedLevel}`,
    type: "ENCHANTMENT",
    heroClass: "ANY",
    rarity: "LEGENDARY",
    description: descParts.join(", "),
    onInitialized: {
      class: "MetaSpell",
      spells: initSpells,
    },
    ...(params.passiveTriggerClass && params.passiveTriggerClass !== "NONE"
      ? {
          trigger: {
            eventTrigger: {
              class: params.passiveTriggerClass,
              targetPlayer: "SELF",
            },
            spell: params.passiveTriggerSpell ?? {
              class: "BuffHeroSpell",
              target: "FRIENDLY_HERO",
              armorBonus: 1,
            },
          },
        }
      : {}),
    attributes: {
      HIDDEN: true,
    },
    collectible: false,
    set: "ROGUE",
    fileFormatVersion: 1,
  };

  return {
    cardKey: params.cardKey,
    cardDesc,
  };
}

export type EquipmentPassiveTemplate =
  | "CHEAPER_SPELLS"
  | "SPELL_POWER"
  | "UNIT_BUFF"
  | "EXTRA_STARTING_MANA";

export function createEquipmentTreasureCardEntry(params: {
  cardKey?: string;
  name: string;
  description?: string;
  template?: EquipmentPassiveTemplate;
}): AuthoringCardEntry {
  const slug = slugifyCardIdSegment(params.name, "relic");
  const cardKey = params.cardKey?.startsWith("equipment_")
    ? params.cardKey
    : `equipment_${slug}`;
  const template = params.template ?? "CHEAPER_SPELLS";

  const templateFields: Partial<AuthoringCardDesc> =
    template === "SPELL_POWER"
      ? {
          description: params.description || "Passive: Spellpower +2.",
          attributes: {
            EQUIPMENT: true,
            NEVER_MULLIGANS: true,
            SPELL_DAMAGE: 2,
          },
        }
      : template === "UNIT_BUFF"
      ? {
          description: params.description || "Passive: Your minions have +1/+1.",
          aura: {
            class: "BuffAura",
            target: "FRIENDLY_MINIONS",
            attackBonus: 1,
            hpBonus: 1,
          },
          attributes: {
            EQUIPMENT: true,
            NEVER_MULLIGANS: true,
          },
        }
      : template === "EXTRA_STARTING_MANA"
      ? {
          description: params.description || "Passive: Start each match with +1 empty Lun.",
          onInitialized: {
            class: "ModifyMaxManaSpell",
            value: 1,
          },
          attributes: {
            EQUIPMENT: true,
            NEVER_MULLIGANS: true,
          },
        }
      : {
          description: params.description || "Passive: Your Spells cost (1) less.",
          cardCostModifier: {
            class: "CardCostModifier",
            value: -1,
            cardType: "SPELL",
          },
          attributes: {
            EQUIPMENT: true,
            NEVER_MULLIGANS: true,
          },
        };

  return {
    cardKey,
    cardDesc: {
      name: params.name.trim() || "Ancient Relic",
      type: "ENCHANTMENT",
      heroClass: "ANY",
      rarity: "EPIC",
      ...templateFields,
      gameTriggers: [
        {
          eventTrigger: {
            class: "PreGameStartTrigger",
            targetPlayer: "SELF",
          },
          spell: {
            class: "MetaSpell",
            spells: [
              {
                class: "AddEnchantmentSpell",
                target: "FRIENDLY_PLAYER",
                card: cardKey,
              },
              {
                class: "RemoveCardSpell",
                target: "SELF",
              },
            ],
          },
        },
      ],
      collectible: false,
      set: "ROGUE",
      fileFormatVersion: 1,
    },
  };
}

export function createRogueChoiceCardEntry(params: {
  cardKey?: string;
  name: string;
  description: string;
  weight: number;
  triggerEventClass?: string;
  chosenSpell?: Record<string, unknown>;
}): AuthoringCardEntry {
  const slug = slugifyCardIdSegment(params.name, "boon");
  const cardKey = params.cardKey?.startsWith("rogue_choice_")
    ? params.cardKey
    : `rogue_choice_${slug}`;
  const weight = Number.isFinite(params.weight) ? Math.max(0, params.weight) : 1.0;
  const triggerClass = params.triggerEventClass || "SpellCastedTrigger";

  const triggers =
    triggerClass === "NONE"
      ? []
      : [
          {
            eventTrigger: {
              class: triggerClass,
              sourcePlayer: "SELF",
            },
            spell: {
              class: "DrawCardSpell",
              value: 1,
            },
          },
        ];

  return {
    cardKey,
    cardDesc: {
      name: params.name.trim() || "Run Boon",
      type: "ROGUE_CHOICE",
      heroClass: "ANY",
      rarity: "RARE",
      baseManaCost: 0,
      description:
        params.description.trim() || "Choose this Rogue Run blessing to empower your deck.",
      rogueInfo: {
        weight,
        triggers,
        chosenSpell: params.chosenSpell ?? {
          class: "AddEnchantmentSpell",
          target: "FRIENDLY_PLAYER",
          trigger: triggers[0] ?? {
            eventTrigger: { class: "TurnEndTrigger", targetPlayer: "SELF" },
            spell: { class: "BuffHeroSpell", target: "FRIENDLY_HERO", armorBonus: 2 },
          },
        },
      },
      collectible: false,
      set: "ROGUE",
      fileFormatVersion: 1,
    },
  };
}

export function adjustDeckCardCopies(
  deckCardIds: string[],
  cardId: string,
  delta: number
): string[] {
  const trimmed = cardId.trim();
  if (!trimmed || delta === 0) return deckCardIds;
  if (delta > 0) {
    return [...deckCardIds, ...Array.from({ length: delta }, () => trimmed)];
  }
  let remainingToRemove = Math.abs(delta);
  const next: string[] = [];
  for (let i = deckCardIds.length - 1; i >= 0; i--) {
    if (deckCardIds[i] === trimmed && remainingToRemove > 0) {
      remainingToRemove--;
    } else {
      next.push(deckCardIds[i]);
    }
  }
  return next.reverse();
}

export function groupDeckCardCounts(deckCardIds: string[]): { cardId: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const id of deckCardIds) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([cardId, count]) => ({ cardId, count }));
}

export const RogueEncounterBuilder: React.FC<RogueEncounterBuilderProps> = ({
  projectId,
  headRevisionId,
  cardsMap,
  encounterSpec,
  onCommitEncounter,
  onLaunchSeededEncounter,
}) => {
  const [draftCardsMap, setDraftCardsMap] = useState<CardsMap>(() => ({ ...cardsMap }));
  const [draftSpec, setDraftSpec] = useState<RogueEncounterSpec>(() => {
    const initialDeck = encounterSpec?.bossDeckCardIds ?? encounterSpec?.deckCardIds ?? [];
    return {
      bossHeroCardKey: encounterSpec?.bossHeroCardKey ?? "",
      bossHeroPowerCardKey: encounterSpec?.bossHeroPowerCardKey ?? "",
      scalingEnchantmentCardKey:
        encounterSpec?.scalingEnchantmentCardKey ?? "level_scaling_encounter",
      encounterLevel: encounterSpec?.encounterLevel ?? 3,
      bossDeckCardIds: [...initialDeck],
      deckCardIds: [...initialDeck],
      rewardTreasureCardKeys: [...(encounterSpec?.rewardTreasureCardKeys ?? [])],
      rogueChoiceCardKeys: [...(encounterSpec?.rogueChoiceCardKeys ?? [])],
      seed: encounterSpec?.seed ?? 424242,
    };
  });

  // Sync when headRevisionId / projectId advances externally
  useEffect(() => {
    setDraftCardsMap({ ...cardsMap });
    const deck = encounterSpec?.bossDeckCardIds ?? encounterSpec?.deckCardIds ?? [];
    const heroFallback =
      encounterSpec?.bossHeroCardKey ||
      Object.keys(cardsMap).find((k) => cardsMap[k]?.cardDesc.type === "HERO") ||
      "";
    const powerFallback =
      encounterSpec?.bossHeroPowerCardKey ||
      Object.keys(cardsMap).find((k) => cardsMap[k]?.cardDesc.type === "HERO_POWER") ||
      "";
    const scalingFallback =
      encounterSpec?.scalingEnchantmentCardKey ||
      Object.keys(cardsMap).find(
        (k) =>
          cardsMap[k]?.cardDesc.type === "ENCHANTMENT" &&
          !cardsMap[k]?.cardDesc.attributes?.EQUIPMENT
      ) ||
      "level_scaling_encounter";

    setDraftSpec({
      bossHeroCardKey: heroFallback,
      bossHeroPowerCardKey: powerFallback,
      scalingEnchantmentCardKey: scalingFallback,
      encounterLevel: encounterSpec?.encounterLevel ?? 3,
      bossDeckCardIds: [...deck],
      deckCardIds: [...deck],
      rewardTreasureCardKeys: [...(encounterSpec?.rewardTreasureCardKeys ?? [])],
      rogueChoiceCardKeys: [...(encounterSpec?.rogueChoiceCardKeys ?? [])],
      seed: encounterSpec?.seed ?? 424242,
    });
  }, [projectId, headRevisionId, cardsMap, encounterSpec]);

  // Inline creation form state: Boss Hero
  const [showNewHeroForm, setShowNewHeroForm] = useState(false);
  const [newHeroName, setNewHeroName] = useState("Cinder Lord Ignis");
  const [newHeroHp, setNewHeroHp] = useState(45);
  const [newHeroArmor, setNewHeroArmor] = useState(5);
  const [newHeroClass, setNewHeroClass] = useState("RUST");

  // Inline creation form state: Boss Skill
  const [showNewSkillForm, setShowNewSkillForm] = useState(false);
  const [newSkillName, setNewSkillName] = useState("Pyroclasmic Decree");
  const [newSkillCost, setNewSkillCost] = useState(2);
  const [newSkillDesc, setNewSkillDesc] = useState("Deal 2 damage to all enemy minions.");
  const [newSkillSpellJson, setNewSkillSpellJson] = useState(
    JSON.stringify({ class: "DamageSpell", target: "ENEMY_MINIONS", value: 2 }, null, 2)
  );
  const [skillSpellError, setSkillSpellError] = useState<string | null>(null);

  // Scaling rule controls
  const [scalingPassiveTrigger, setScalingPassiveTrigger] = useState<string>("NONE");

  // Decklist addition controls
  const [selectedDeckAddKey, setSelectedDeckAddKey] = useState<string>("");
  const [customStandardCardId, setCustomStandardCardId] = useState<string>("");

  // Treasure & ROGUE_CHOICE inline creation state
  const [newTreasureName, setNewTreasureName] = useState("Emberforged Signet");
  const [newTreasureDesc, setNewTreasureDesc] = useState("Passive: Your Spells cost (1) less.");
  const [newTreasureTemplate, setNewTreasureTemplate] =
    useState<EquipmentPassiveTemplate>("CHEAPER_SPELLS");

  const [newChoiceName, setNewChoiceName] = useState("Pact of Living Flame");
  const [newChoiceDesc, setNewChoiceDesc] = useState(
    "Whenever you cast a spell, draw a card."
  );
  const [newChoiceWeight, setNewChoiceWeight] = useState(1.5);
  const [newChoiceTrigger, setNewChoiceTrigger] = useState("SpellCastedTrigger");

  const [committing, setCommitting] = useState(false);

  const heroEntries = useMemo(
    () =>
      Object.values(draftCardsMap).filter((entry) => entry.cardDesc.type === "HERO"),
    [draftCardsMap]
  );

  const heroPowerEntries = useMemo(
    () =>
      Object.values(draftCardsMap).filter((entry) => entry.cardDesc.type === "HERO_POWER"),
    [draftCardsMap]
  );

  const playableProjectEntries = useMemo(
    () =>
      Object.values(draftCardsMap).filter(
        (entry) =>
          entry.cardDesc.type !== "HERO" &&
          entry.cardDesc.type !== "HERO_POWER" &&
          entry.cardDesc.type !== "ENCHANTMENT" &&
          entry.cardDesc.type !== "ROGUE_CHOICE" &&
          entry.cardDesc.type !== "CLASS" &&
          entry.cardDesc.type !== "FORMAT"
      ),
    [draftCardsMap]
  );

  const equipmentEntries = useMemo(
    () =>
      Object.values(draftCardsMap).filter(
        (entry) =>
          entry.cardDesc.type === "ENCHANTMENT" &&
          Boolean(entry.cardDesc.attributes?.EQUIPMENT)
      ),
    [draftCardsMap]
  );

  const rogueChoiceEntries = useMemo(
    () =>
      Object.values(draftCardsMap).filter((entry) => entry.cardDesc.type === "ROGUE_CHOICE"),
    [draftCardsMap]
  );

  const activeBossHero = draftSpec.bossHeroCardKey
    ? draftCardsMap[draftSpec.bossHeroCardKey]
    : undefined;
  const activeBossSkill = draftSpec.bossHeroPowerCardKey
    ? draftCardsMap[draftSpec.bossHeroPowerCardKey]
    : undefined;

  const deckCardIds = draftSpec.bossDeckCardIds ?? draftSpec.deckCardIds ?? [];
  const groupedDeck = useMemo(() => groupDeckCardCounts(deckCardIds), [deckCardIds]);

  const setDeckIds = (nextIds: string[]) => {
    setDraftSpec((prev) => ({
      ...prev,
      bossDeckCardIds: nextIds,
      deckCardIds: nextIds,
    }));
  };

  const handleCreateBossHero = () => {
    const entry = createBossHeroCardEntry({
      name: newHeroName,
      hp: newHeroHp,
      armor: newHeroArmor,
      heroClass: newHeroClass,
      heroPowerKey: draftSpec.bossHeroPowerCardKey || undefined,
    });
    setDraftCardsMap((prev) => ({
      ...prev,
      [entry.cardKey]: entry,
    }));
    setDraftSpec((prev) => ({
      ...prev,
      bossHeroCardKey: entry.cardKey,
    }));
    setShowNewHeroForm(false);
  };

  const handleCreateBossSkill = () => {
    let parsedSpell: Record<string, unknown>;
    try {
      parsedSpell = JSON.parse(newSkillSpellJson) as Record<string, unknown>;
      setSkillSpellError(null);
    } catch (err) {
      setSkillSpellError(actionFailure(err, "Check the skill spell and try again."));
      return;
    }

    const entry = createBossSkillCardEntry({
      name: newSkillName,
      manaCost: newSkillCost,
      description: newSkillDesc,
      heroClass: activeBossHero?.cardDesc.heroClass || "RUST",
      spell: parsedSpell,
    });

    setDraftCardsMap((prev) => {
      const next = { ...prev, [entry.cardKey]: entry };
      if (draftSpec.bossHeroCardKey && next[draftSpec.bossHeroCardKey]) {
        const hero = next[draftSpec.bossHeroCardKey];
        next[draftSpec.bossHeroCardKey] = {
          ...hero,
          cardDesc: {
            ...hero.cardDesc,
            heroPower: entry.cardKey,
          },
        };
      }
      return next;
    });
    setDraftSpec((prev) => ({
      ...prev,
      bossHeroPowerCardKey: entry.cardKey,
    }));
    setShowNewSkillForm(false);
  };

  const handleLevelChange = (nextLevel: number) => {
    const clamped = Math.max(1, Math.min(8, Math.round(nextLevel)));
    const scalingKey = draftSpec.scalingEnchantmentCardKey || "level_scaling_encounter";
    const updatedScaling = buildEncounterScalingCardEntry({
      cardKey: scalingKey,
      level: clamped,
      passiveTriggerClass: scalingPassiveTrigger,
    });
    setDraftCardsMap((prev) => ({
      ...prev,
      [scalingKey]: updatedScaling,
    }));
    setDraftSpec((prev) => ({
      ...prev,
      encounterLevel: clamped,
      scalingEnchantmentCardKey: scalingKey,
    }));
  };

  const handleScalingTriggerChange = (triggerClass: string) => {
    setScalingPassiveTrigger(triggerClass);
    const scalingKey = draftSpec.scalingEnchantmentCardKey || "level_scaling_encounter";
    const updatedScaling = buildEncounterScalingCardEntry({
      cardKey: scalingKey,
      level: draftSpec.encounterLevel ?? 3,
      passiveTriggerClass: triggerClass,
    });
    setDraftCardsMap((prev) => ({
      ...prev,
      [scalingKey]: updatedScaling,
    }));
  };

  const handleCreateEquipmentTreasure = () => {
    const entry = createEquipmentTreasureCardEntry({
      name: newTreasureName,
      description: newTreasureDesc,
      template: newTreasureTemplate,
    });
    setDraftCardsMap((prev) => ({
      ...prev,
      [entry.cardKey]: entry,
    }));
    setDraftSpec((prev) => ({
      ...prev,
      rewardTreasureCardKeys: Array.from(
        new Set([...(prev.rewardTreasureCardKeys ?? []), entry.cardKey])
      ),
    }));
  };

  const handleCreateRogueChoice = () => {
    const entry = createRogueChoiceCardEntry({
      name: newChoiceName,
      description: newChoiceDesc,
      weight: newChoiceWeight,
      triggerEventClass: newChoiceTrigger,
    });
    setDraftCardsMap((prev) => ({
      ...prev,
      [entry.cardKey]: entry,
    }));
    setDraftSpec((prev) => ({
      ...prev,
      rogueChoiceCardKeys: Array.from(
        new Set([...(prev.rogueChoiceCardKeys ?? []), entry.cardKey])
      ),
      rewardTreasureCardKeys: Array.from(
        new Set([...(prev.rewardTreasureCardKeys ?? []), entry.cardKey])
      ),
    }));
  };

  const toggleRewardPoolKey = (cardKey: string, isChoice = false) => {
    setDraftSpec((prev) => {
      const treasures = new Set(prev.rewardTreasureCardKeys ?? []);
      if (treasures.has(cardKey)) {
        treasures.delete(cardKey);
      } else {
        treasures.add(cardKey);
      }
      const choices = new Set(prev.rogueChoiceCardKeys ?? []);
      if (isChoice) {
        if (choices.has(cardKey)) {
          choices.delete(cardKey);
        } else {
          choices.add(cardKey);
        }
      }
      return {
        ...prev,
        rewardTreasureCardKeys: Array.from(treasures),
        rogueChoiceCardKeys: Array.from(choices),
      };
    });
  };

  const handleSaveEncounter = async () => {
    setCommitting(true);
    try {
      const normalizedSpec: RogueEncounterSpec = {
        ...draftSpec,
        bossDeckCardIds: deckCardIds,
        deckCardIds,
      };
      await onCommitEncounter({
        cardsMap: draftCardsMap,
        encounterSpec: normalizedSpec,
        summary: `Updated Rogue Encounter (Level ${normalizedSpec.encounterLevel ?? 3}, ${
          deckCardIds.length
        } deck cards, seed ${normalizedSpec.seed ?? 424242})`,
      });
    } finally {
      setCommitting(false);
    }
  };

  const handleLaunchEncounter = async () => {
    const seed = Number.isFinite(draftSpec.seed) ? Math.round(draftSpec.seed!) : 424242;
    await handleSaveEncounter();
    onLaunchSeededEncounter?.(seed);
  };

  return (
    <div
      data-testid="rogue-encounter-builder"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        background: "#15182b",
        color: "#e9ecf8",
        padding: 12,
        borderRadius: 8,
        border: "1px solid #2b3154",
      }}
    >
      {/* Header + Seeded Encounter Launcher */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
          justifyContent: "space-between",
          paddingBottom: 8,
          borderBottom: "1px solid #252b4a",
        }}
      >
        <div>
          <strong style={{ fontSize: 13 }}>
            Rogue Run Boss Encounter &amp; Treasure Builder (`ROGUE_ENCOUNTER`)
          </strong>
          <div style={{ fontSize: 11, opacity: 0.75 }}>
            Project `{projectId}` (Base Rev `{headRevisionId.slice(0, 8)}`)
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 4 }}>
            <span>Seed:</span>
            <input
              type="number"
              data-testid="encounter-seed-input"
              value={draftSpec.seed ?? 424242}
              onChange={(e) =>
                setDraftSpec((prev) => ({
                  ...prev,
                  seed: Math.round(Number(e.target.value) || 0),
                }))
              }
              style={{
                width: 96,
                background: "#0d0f1c",
                color: "#fff",
                border: "1px solid #353b63",
                padding: "3px 6px",
                borderRadius: 4,
              }}
            />
          </label>
          <button
            type="button"
            onClick={() =>
              setDraftSpec((prev) => ({
                ...prev,
                seed: Math.floor(100000 + Math.random() * 900000),
              }))
            }
            style={{ fontSize: 11, padding: "3px 7px" }}
          >
            Random Seed
          </button>
          <button
            type="button"
            data-testid="save-encounter-btn"
            disabled={committing}
            onClick={() => void handleSaveEncounter()}
            style={{
              fontSize: 12,
              padding: "4px 12px",
              borderRadius: 5,
              background: "#22345e",
              border: "1px solid #5e73b8",
              color: "#fff",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {committing ? "Saving…" : "Save Encounter"}
          </button>
          <button
            type="button"
            data-testid="launch-seeded-encounter-btn"
            disabled={committing}
            onClick={() => void handleLaunchEncounter()}
            style={{
              fontSize: 12,
              padding: "4px 12px",
              borderRadius: 5,
              background: "#2a6f4e",
              border: "1px solid #48a97b",
              color: "#fff",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Launch Seeded Boss Encounter in WebGL
          </button>
        </div>
      </div>

      {/* Row 1: Boss Hero + Boss Skill */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 10 }}>
        {/* 1. Boss Hero */}
        <div
          style={{
            background: "#0f1221",
            padding: 10,
            borderRadius: 6,
            border: "1px solid #262b47",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong>1. Boss Hero (`type: &quot;HERO&quot;`)</strong>
            <button
              type="button"
              data-testid="toggle-new-boss-hero-btn"
              onClick={() => setShowNewHeroForm((v) => !v)}
              style={{ fontSize: 11, padding: "2px 8px" }}
            >
              {showNewHeroForm ? "Cancel" : "Create New Boss Hero"}
            </button>
          </div>

          <select
            data-testid="boss-hero-select"
            value={draftSpec.bossHeroCardKey ?? ""}
            onChange={(e) =>
              setDraftSpec((prev) => ({ ...prev, bossHeroCardKey: e.target.value }))
            }
            style={{ background: "#15182b", color: "#fff", padding: "4px 6px" }}
          >
            <option value="">-- Select Boss Hero --</option>
            {heroEntries.map((h) => (
              <option key={h.cardKey} value={h.cardKey}>
                {h.cardDesc.name || h.cardKey} ({h.cardKey}, {h.cardDesc.baseHp ?? 30} HP)
              </option>
            ))}
          </select>

          {activeBossHero && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, fontSize: 11 }}>
              <label>
                Name:
                <input
                  type="text"
                  value={activeBossHero.cardDesc.name ?? ""}
                  onChange={(e) =>
                    setDraftCardsMap((prev) => ({
                      ...prev,
                      [activeBossHero.cardKey]: {
                        ...activeBossHero,
                        cardDesc: { ...activeBossHero.cardDesc, name: e.target.value },
                      },
                    }))
                  }
                  style={{ width: 120, marginLeft: 4 }}
                />
              </label>
              <label>
                HP:
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={activeBossHero.cardDesc.baseHp ?? 40}
                  onChange={(e) => {
                    const hp = Math.max(1, Number(e.target.value) || 30);
                    setDraftCardsMap((prev) => ({
                      ...prev,
                      [activeBossHero.cardKey]: {
                        ...activeBossHero,
                        cardDesc: {
                          ...activeBossHero.cardDesc,
                          baseHp: hp,
                          attributes: {
                            ...activeBossHero.cardDesc.attributes,
                            MAX_HP: hp,
                          },
                        },
                      },
                    }));
                  }}
                  style={{ width: 54, marginLeft: 4 }}
                />
              </label>
              <label>
                Armor:
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={Number(activeBossHero.cardDesc.attributes?.ARMOR ?? 0)}
                  onChange={(e) => {
                    const armor = Math.max(0, Number(e.target.value) || 0);
                    setDraftCardsMap((prev) => ({
                      ...prev,
                      [activeBossHero.cardKey]: {
                        ...activeBossHero,
                        cardDesc: {
                          ...activeBossHero.cardDesc,
                          armor,
                          attributes: {
                            ...activeBossHero.cardDesc.attributes,
                            ARMOR: armor,
                          },
                        },
                      },
                    }));
                  }}
                  style={{ width: 50, marginLeft: 4 }}
                />
              </label>
              <label>
                Class:
                <select
                  value={activeBossHero.cardDesc.heroClass ?? "RUST"}
                  onChange={(e) =>
                    setDraftCardsMap((prev) => ({
                      ...prev,
                      [activeBossHero.cardKey]: {
                        ...activeBossHero,
                        cardDesc: { ...activeBossHero.cardDesc, heroClass: e.target.value },
                      },
                    }))
                  }
                  style={{ marginLeft: 4 }}
                >
                  {HERO_CLASS_OPTIONS.map((hc) => (
                    <option key={hc} value={hc}>
                      {hc}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {showNewHeroForm && (
            <div
              data-testid="new-boss-hero-form"
              style={{
                background: "#15182b",
                padding: 8,
                borderRadius: 5,
                border: "1px solid #353b63",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <input
                type="text"
                data-testid="new-boss-hero-name"
                placeholder="Boss Hero Name"
                value={newHeroName}
                onChange={(e) => setNewHeroName(e.target.value)}
              />
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <label>
                  HP:
                  <input
                    type="number"
                    data-testid="new-boss-hero-hp"
                    value={newHeroHp}
                    onChange={(e) => setNewHeroHp(Number(e.target.value) || 30)}
                    style={{ width: 54, marginLeft: 4 }}
                  />
                </label>
                <label>
                  Armor:
                  <input
                    type="number"
                    data-testid="new-boss-hero-armor"
                    value={newHeroArmor}
                    onChange={(e) => setNewHeroArmor(Number(e.target.value) || 0)}
                    style={{ width: 54, marginLeft: 4 }}
                  />
                </label>
                <label>
                  Class:
                  <select
                    data-testid="new-boss-hero-class"
                    value={newHeroClass}
                    onChange={(e) => setNewHeroClass(e.target.value)}
                    style={{ marginLeft: 4 }}
                  >
                    {HERO_CLASS_OPTIONS.map((hc) => (
                      <option key={hc} value={hc}>
                        {hc}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <button
                type="button"
                data-testid="confirm-create-boss-hero-btn"
                onClick={handleCreateBossHero}
                style={{ fontSize: 11, padding: "4px 8px" }}
              >
                Create &amp; Select Boss Hero
              </button>
            </div>
          )}
        </div>

        {/* 2. Boss Skill */}
        <div
          style={{
            background: "#0f1221",
            padding: 10,
            borderRadius: 6,
            border: "1px solid #262b47",
            display: "flex",
            flexDirection: "column",
            gap: 8,
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong>2. Boss Skill (`type: &quot;HERO_POWER&quot;`)</strong>
            <button
              type="button"
              data-testid="toggle-new-boss-skill-btn"
              onClick={() => setShowNewSkillForm((v) => !v)}
              style={{ fontSize: 11, padding: "2px 8px" }}
            >
              {showNewSkillForm ? "Cancel" : "Create New Boss Skill"}
            </button>
          </div>

          <select
            data-testid="boss-skill-select"
            value={draftSpec.bossHeroPowerCardKey ?? ""}
            onChange={(e) => {
              const powerKey = e.target.value;
              setDraftSpec((prev) => ({ ...prev, bossHeroPowerCardKey: powerKey }));
              if (draftSpec.bossHeroCardKey && draftCardsMap[draftSpec.bossHeroCardKey]) {
                const hero = draftCardsMap[draftSpec.bossHeroCardKey];
                setDraftCardsMap((prev) => ({
                  ...prev,
                  [hero.cardKey]: {
                    ...hero,
                    cardDesc: { ...hero.cardDesc, heroPower: powerKey },
                  },
                }));
              }
            }}
            style={{ background: "#15182b", color: "#fff", padding: "4px 6px" }}
          >
            <option value="">-- Select Boss Skill --</option>
            {heroPowerEntries.map((hp) => (
              <option key={hp.cardKey} value={hp.cardKey}>
                {hp.cardDesc.name || hp.cardKey} (Cost {hp.cardDesc.baseManaCost ?? 2})
              </option>
            ))}
          </select>

          {activeBossSkill && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11 }}>
              <div style={{ display: "flex", gap: 6 }}>
                <label>
                  Cost:
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={activeBossSkill.cardDesc.baseManaCost ?? 2}
                    onChange={(e) =>
                      setDraftCardsMap((prev) => ({
                        ...prev,
                        [activeBossSkill.cardKey]: {
                          ...activeBossSkill,
                          cardDesc: {
                            ...activeBossSkill.cardDesc,
                            baseManaCost: Math.max(0, Number(e.target.value) || 0),
                          },
                        },
                      }))
                    }
                    style={{ width: 48, marginLeft: 4 }}
                  />
                </label>
                <input
                  type="text"
                  value={activeBossSkill.cardDesc.description ?? ""}
                  onChange={(e) =>
                    setDraftCardsMap((prev) => ({
                      ...prev,
                      [activeBossSkill.cardKey]: {
                        ...activeBossSkill,
                        cardDesc: {
                          ...activeBossSkill.cardDesc,
                          description: e.target.value,
                        },
                      },
                    }))
                  }
                  placeholder="Boss Skill description"
                  style={{ flex: 1 }}
                />
              </div>
            </div>
          )}

          {showNewSkillForm && (
            <div
              data-testid="new-boss-skill-form"
              style={{
                background: "#15182b",
                padding: 8,
                borderRadius: 5,
                border: "1px solid #353b63",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="text"
                  data-testid="new-boss-skill-name"
                  placeholder="Skill Name"
                  value={newSkillName}
                  onChange={(e) => setNewSkillName(e.target.value)}
                  style={{ flex: 1 }}
                />
                <label style={{ fontSize: 11 }}>
                  Cost:
                  <input
                    type="number"
                    data-testid="new-boss-skill-cost"
                    min={0}
                    max={10}
                    value={newSkillCost}
                    onChange={(e) => setNewSkillCost(Number(e.target.value) || 0)}
                    style={{ width: 46, marginLeft: 4 }}
                  />
                </label>
              </div>
              <input
                type="text"
                data-testid="new-boss-skill-desc"
                placeholder="Skill Description"
                value={newSkillDesc}
                onChange={(e) => setNewSkillDesc(e.target.value)}
              />
              <textarea
                rows={4}
                data-testid="new-boss-skill-spell-json"
                value={newSkillSpellJson}
                onChange={(e) => setNewSkillSpellJson(e.target.value)}
                style={{ fontFamily: "monospace", fontSize: 11 }}
              />
              {skillSpellError && (
                <div style={{ color: "#ff8a8a", fontSize: 11 }}>{skillSpellError}</div>
              )}
              <button
                type="button"
                data-testid="confirm-create-boss-skill-btn"
                onClick={handleCreateBossSkill}
                style={{ fontSize: 11, padding: "4px 8px" }}
              >
                Create &amp; Bind Boss Skill
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 3. Encounter Scaling Level (1..8) + Passive Rule Enchantment */}
      <div
        style={{
          background: "#0f1221",
          padding: 10,
          borderRadius: 6,
          border: "1px solid #262b47",
          display: "flex",
          flexWrap: "wrap",
          gap: 12,
          alignItems: "center",
          fontSize: 12,
        }}
      >
        <strong>3. Encounter Scaling Level (`level_1..8.json` `onInitialized`):</strong>
        <select
          data-testid="encounter-level-select"
          value={draftSpec.encounterLevel ?? 3}
          onChange={(e) => handleLevelChange(Number(e.target.value))}
          style={{ background: "#15182b", color: "#fff", padding: "4px 8px" }}
        >
          {[1, 2, 3, 4, 5, 6, 7, 8].map((lvl) => (
            <option key={lvl} value={lvl}>
              {ENCOUNTER_LEVEL_PRESETS[lvl].label}
            </option>
          ))}
        </select>

        <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span>Rule Trigger:</span>
          <select
            data-testid="scaling-passive-trigger-select"
            value={scalingPassiveTrigger}
            onChange={(e) => handleScalingTriggerChange(e.target.value)}
            style={{ background: "#15182b", color: "#fff", padding: "4px 6px" }}
          >
            <option value="NONE">None (HP &amp; Starting Lun only)</option>
            <option value="TurnStartTrigger">TurnStartTrigger (+1 Armor each turn)</option>
            <option value="SpellCastedTrigger">SpellCastedTrigger (+1 Armor per spell)</option>
            <option value="MinionDeathTrigger">MinionDeathTrigger (+1 Armor on death)</option>
          </select>
        </label>

        <span style={{ fontSize: 11, opacity: 0.75 }}>
          Key: <code>{draftSpec.scalingEnchantmentCardKey}</code>
        </span>
      </div>

      {/* 4. Boss Decklist Editor */}
      <div
        style={{
          background: "#0f1221",
          padding: 10,
          borderRadius: 6,
          border: "1px solid #262b47",
          display: "flex",
          flexDirection: "column",
          gap: 8,
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong>4. Boss Decklist</strong>
          <span data-testid="boss-deck-total-counter" style={{ color: "#fab982", fontWeight: 600 }}>
            Total Deck Cards: {deckCardIds.length}
          </span>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <select
            data-testid="deck-add-project-card-select"
            value={selectedDeckAddKey}
            onChange={(e) => setSelectedDeckAddKey(e.target.value)}
            style={{ background: "#15182b", color: "#fff", padding: "3px 6px" }}
          >
            <option value="">-- Project Card --</option>
            {playableProjectEntries.map((c) => (
              <option key={c.cardKey} value={c.cardKey}>
                {c.cardDesc.name || c.cardKey} ({c.cardKey})
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="add-project-card-to-deck-btn"
            disabled={!selectedDeckAddKey}
            onClick={() => {
              if (!selectedDeckAddKey) return;
              setDeckIds(adjustDeckCardCopies(deckCardIds, selectedDeckAddKey, 1));
            }}
            style={{ fontSize: 11, padding: "3px 8px" }}
          >
            + Add Project Card
          </button>

          <input
            type="text"
            data-testid="custom-standard-card-id-input"
            placeholder="Standard card ID (e.g. spell_fireball)"
            value={customStandardCardId}
            onChange={(e) => setCustomStandardCardId(e.target.value)}
            style={{ width: 220, background: "#15182b", color: "#fff", border: "1px solid #343a63", padding: "3px 6px" }}
          />
          <button
            type="button"
            data-testid="add-standard-card-to-deck-btn"
            disabled={!customStandardCardId.trim()}
            onClick={() => {
              const id = customStandardCardId.trim();
              if (!id) return;
              setDeckIds(adjustDeckCardCopies(deckCardIds, id, 1));
              setCustomStandardCardId("");
            }}
            style={{ fontSize: 11, padding: "3px 8px" }}
          >
            + Add Card ID
          </button>
        </div>

        {groupedDeck.length === 0 ? (
          <div style={{ fontSize: 11, opacity: 0.7 }}>
            No cards in boss decklist yet. Add project cards or standard Spellsource card IDs above.
          </div>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {groupedDeck.map(({ cardId, count }) => (
              <div
                key={cardId}
                data-testid={`deck-entry-${cardId}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  background: "#15182b",
                  padding: "4px 8px",
                  borderRadius: 4,
                  border: "1px solid #323861",
                  fontSize: 11,
                }}
              >
                <code>
                  {count}x {cardId}
                </code>
                <button
                  type="button"
                  data-testid={`deck-inc-${cardId}`}
                  onClick={() => setDeckIds(adjustDeckCardCopies(deckCardIds, cardId, 1))}
                  style={{ fontSize: 11, padding: "0 5px" }}
                >
                  +
                </button>
                <button
                  type="button"
                  data-testid={`deck-dec-${cardId}`}
                  onClick={() => setDeckIds(adjustDeckCardCopies(deckCardIds, cardId, -1))}
                  style={{ fontSize: 11, padding: "0 5px" }}
                >
                  -
                </button>
                <button
                  type="button"
                  data-testid={`deck-remove-${cardId}`}
                  onClick={() => setDeckIds(deckCardIds.filter((c) => c !== cardId))}
                  style={{ fontSize: 10, padding: "0 5px", color: "#ff9b9b" }}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 5. Custom Treasure (`equipment_*`) & `ROGUE_CHOICE` Reward Pool */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))",
          gap: 10,
        }}
      >
        {/* Equipment Passive Treasures */}
        <div
          style={{
            background: "#0f1221",
            padding: 10,
            borderRadius: 6,
            border: "1px solid #262b47",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 12,
          }}
        >
          <strong>5A. Passive Treasures (`equipment_*`, `EQUIPMENT: true`)</strong>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {equipmentEntries.map((eq) => {
              const active = (draftSpec.rewardTreasureCardKeys ?? []).includes(eq.cardKey);
              return (
                <label
                  key={eq.cardKey}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "4px 6px",
                    background: "#15182b",
                    borderRadius: 4,
                    fontSize: 11,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={active}
                    onChange={() => toggleRewardPoolKey(eq.cardKey, false)}
                  />
                  <strong>{eq.cardDesc.name || eq.cardKey}</strong>
                  <span style={{ opacity: 0.75 }}>({eq.cardDesc.description})</span>
                </label>
              );
            })}
          </div>

          <div
            style={{
              marginTop: 4,
              padding: 8,
              background: "#15182b",
              borderRadius: 5,
              border: "1px solid #2b3154",
              display: "flex",
              flexDirection: "column",
              gap: 5,
            }}
          >
            <input
              type="text"
              data-testid="new-treasure-name-input"
              placeholder="Passive Treasure Name"
              value={newTreasureName}
              onChange={(e) => setNewTreasureName(e.target.value)}
            />
            <select
              data-testid="new-treasure-template-select"
              value={newTreasureTemplate}
              onChange={(e) =>
                setNewTreasureTemplate(e.target.value as EquipmentPassiveTemplate)
              }
            >
              <option value="CHEAPER_SPELLS">Your Spells cost (1) less</option>
              <option value="SPELL_POWER">Spellpower +2</option>
              <option value="UNIT_BUFF">Friendly minions have +1/+1</option>
              <option value="EXTRA_STARTING_MANA">+1 Starting Empty Lun</option>
            </select>
            <input
              type="text"
              data-testid="new-treasure-desc-input"
              placeholder="Treasure Description"
              value={newTreasureDesc}
              onChange={(e) => setNewTreasureDesc(e.target.value)}
            />
            <button
              type="button"
              data-testid="create-treasure-btn"
              onClick={handleCreateEquipmentTreasure}
              style={{ fontSize: 11, padding: "4px 8px" }}
            >
              + Create Passive `equipment_*` Treasure
            </button>
          </div>
        </div>

        {/* ROGUE_CHOICE Cards */}
        <div
          style={{
            background: "#0f1221",
            padding: 10,
            borderRadius: 6,
            border: "1px solid #262b47",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 12,
          }}
        >
          <strong>5B. `ROGUE_CHOICE` Reward Pool (`rogueInfo` weight &amp; triggers)</strong>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {rogueChoiceEntries.map((rc) => {
              const active =
                (draftSpec.rogueChoiceCardKeys ?? []).includes(rc.cardKey) ||
                (draftSpec.rewardTreasureCardKeys ?? []).includes(rc.cardKey);
              const weight = Number((rc.cardDesc.rogueInfo as Record<string, unknown> | undefined)?.weight ?? 1);
              return (
                <label
                  key={rc.cardKey}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "4px 6px",
                    background: "#15182b",
                    borderRadius: 4,
                    fontSize: 11,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={active}
                    onChange={() => toggleRewardPoolKey(rc.cardKey, true)}
                  />
                  <strong>{rc.cardDesc.name || rc.cardKey}</strong>
                  <span style={{ color: "#00f5d4" }}>(w={weight})</span>
                  <span style={{ opacity: 0.75 }}>{rc.cardDesc.description}</span>
                </label>
              );
            })}
          </div>

          <div
            style={{
              marginTop: 4,
              padding: 8,
              background: "#15182b",
              borderRadius: 5,
              border: "1px solid #2b3154",
              display: "flex",
              flexDirection: "column",
              gap: 5,
            }}
          >
            <input
              type="text"
              data-testid="new-rogue-choice-name-input"
              placeholder="ROGUE_CHOICE Name"
              value={newChoiceName}
              onChange={(e) => setNewChoiceName(e.target.value)}
            />
            <div style={{ display: "flex", gap: 6 }}>
              <label style={{ fontSize: 11 }}>
                Weight:
                <input
                  type="number"
                  data-testid="new-rogue-choice-weight-input"
                  step={0.1}
                  min={0}
                  max={100}
                  value={newChoiceWeight}
                  onChange={(e) => setNewChoiceWeight(Number(e.target.value) || 1)}
                  style={{ width: 56, marginLeft: 4 }}
                />
              </label>
              <select
                data-testid="new-rogue-choice-trigger-select"
                value={newChoiceTrigger}
                onChange={(e) => setNewChoiceTrigger(e.target.value)}
                style={{ flex: 1 }}
              >
                <option value="SpellCastedTrigger">SpellCastedTrigger</option>
                <option value="MinionSummonedTrigger">MinionSummonedTrigger</option>
                <option value="TurnEndTrigger">TurnEndTrigger</option>
                <option value="AfterPhysicalAttackTrigger">AfterPhysicalAttackTrigger</option>
              </select>
            </div>
            <input
              type="text"
              data-testid="new-rogue-choice-desc-input"
              placeholder="Choice Description"
              value={newChoiceDesc}
              onChange={(e) => setNewChoiceDesc(e.target.value)}
            />
            <button
              type="button"
              data-testid="create-rogue-choice-btn"
              onClick={handleCreateRogueChoice}
              style={{ fontSize: 11, padding: "4px 8px" }}
            >
              + Create `ROGUE_CHOICE` Card
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default RogueEncounterBuilder;
