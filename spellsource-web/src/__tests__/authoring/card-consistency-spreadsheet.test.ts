/**
 * @jest-environment node
 */
import type { CardsMap } from "../../lib/authoring-types";
import {
  buildBatchApplyPatches,
  buildBatchRevertPatches,
  countRowsNeedingLlmRecode,
  lintCardDescriptionAlignment,
  stageSpreadsheetRowEdit,
  mergeCardEdits,
  validateAndNormalizeCardDesc,
  type StagedSpreadsheetEditMap,
} from "../../lib/card-consistency";
import { extractLifecycleHooks } from "../../server/authoring/core/script-authoring";

describe("Keyword-to-CardDesc consistency & spreadsheet dirty-row staging", () => {
  test("syncs Opener -> battlecry + BATTLECRY: true, unwraps Aftermath -> deathrattle + DEATHRATTLES: true, and syncs Guard/Dash/Drain", () => {
    const result = validateAndNormalizeCardDesc("minion_ beetle_guardian", {
      name: "Beetle Guardian",
      type: "MINION",
      baseManaCost: 4,
      baseAttack: 3,
      baseHp: 5,
      description:
        "Guard, Drain. Opener: Gain 3 Armor. Aftermath: Deal 2 damage to the enemy champion.",
      // Simulate common LLM output defects: bare SpellDesc on battlecry & wrapped { spell } on deathrattle
      battlecry: {
        class: "BuffHeroSpell",
        target: "FRIENDLY_HERO",
        armorBonus: 3,
      },
      deathrattle: {
        spell: {
          class: "DamageSpell",
          target: "ENEMY_HERO",
          value: 2,
        },
      },
    });

    expect(result.valid).toBe(true);
    expect(result.normalizedCardDesc.battlecry).toEqual({
      targetSelection: "NONE",
      spell: {
        class: "BuffHeroSpell",
        target: "FRIENDLY_HERO",
        armorBonus: 3,
      },
    });
    // Canonical CardDesc rule: deathrattle is unwrapped SpellDesc
    expect(result.normalizedCardDesc.deathrattle).toEqual({
      class: "DamageSpell",
      target: "ENEMY_HERO",
      value: 2,
    });
    expect(result.normalizedCardDesc.attributes).toMatchObject({
      BATTLECRY: true,
      DEATHRATTLES: true,
      TAUNT: true,
      LIFESTEAL: true,
    });
  });

  test("flags error when description mentions Opener: or Aftermath: without corresponding mechanic object", () => {
    const bad = validateAndNormalizeCardDesc("minion_missing_opener", {
      name: "Broken Initiate",
      type: "MINION",
      baseManaCost: 2,
      baseAttack: 2,
      baseHp: 2,
      description: "Opener: Draw a card.",
    });
    expect(bad.valid).toBe(false);
    expect(bad.errors.join(" ")).toMatch(/Opener:/);
  });

  test("stages spreadsheet row edits locally with zero LLM calls and generates atomic apply & bit-exact revert patches", () => {
    const fetchSpy = jest.fn();
    const originalFetch = global.fetch;
    global.fetch = fetchSpy as unknown as typeof fetch;

    try {
      const baseCardsMap: CardsMap = {
        minion_alpha: {
          cardKey: "minion_alpha",
          cardDesc: {
            name: "Alpha Wolf",
            type: "MINION",
            heroClass: "GREEN",
            rarity: "COMMON",
            baseManaCost: 2,
            baseAttack: 2,
            baseHp: 2,
            description: "Dash.",
            attributes: { RUSH: true },
            collectible: true,
            fileFormatVersion: 1,
          },
        },
        spell_beta: {
          cardKey: "spell_beta",
          cardDesc: {
            name: "Beta Spark",
            type: "SPELL",
            heroClass: "RED",
            rarity: "COMMON",
            baseManaCost: 1,
            description: "Deal 2 damage.",
            spell: { class: "DamageSpell", value: 2 },
            collectible: true,
            fileFormatVersion: 1,
          },
        },
        minion_untouched: {
          cardKey: "minion_untouched",
          cardDesc: {
            name: "Untouched Golem",
            type: "MINION",
            heroClass: "ANY",
            rarity: "COMMON",
            baseManaCost: 5,
            baseAttack: 5,
            baseHp: 6,
            description: "",
            collectible: true,
            fileFormatVersion: 1,
          },
        },
      };

      let staged: StagedSpreadsheetEditMap = {};
      // 1. Pure stat edit (no description change -> needsLlmRecode === false)
      staged = stageSpreadsheetRowEdit(
        staged,
        "minion_alpha",
        baseCardsMap.minion_alpha.cardDesc,
        { baseAttack: 3 }
      );
      // 2. Description edit (-> needsLlmRecode === true)
      staged = stageSpreadsheetRowEdit(
        staged,
        "spell_beta",
        baseCardsMap.spell_beta.cardDesc,
        { description: "Deal 4 damage." }
      );
      // 3. New row added
      staged = stageSpreadsheetRowEdit(staged, "minion_gamma", undefined, {
        name: "Gamma Beetle",
        type: "MINION",
        baseManaCost: 3,
        baseAttack: 2,
        baseHp: 4,
        description: "Guard.",
      });

      // Confirm ZERO network / LLM calls fired during staging!
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(Object.keys(staged)).toHaveLength(3);
      expect(staged.minion_alpha.needsLlmRecode).toBe(false);
      expect(staged.spell_beta.needsLlmRecode).toBe(true);
      expect(countRowsNeedingLlmRecode(staged)).toBe(2);

      // Simulate recoded proposals and user unchecking `minion_alpha` (approving only `spell_beta` & `minion_gamma`)
      const reviewedRows = Object.values(staged).map((r) =>
        r.cardKey === "spell_beta"
          ? {
              ...r,
              proposedCardDesc: {
                ...r.originalCardDesc,
                ...r.editedFields,
                spell: { class: "DamageSpell", value: 4 },
              },
            }
          : r
      );

      const approved = new Set(["spell_beta", "minion_gamma"]);
      const { patches, nextCardsMap } = buildBatchApplyPatches(
        baseCardsMap,
        reviewedRows,
        approved
      );

      expect(patches).toHaveLength(2);
      expect(nextCardsMap.minion_alpha.cardDesc.baseAttack).toBe(2); // unchecked -> unchanged!
      expect(nextCardsMap.spell_beta.cardDesc.description).toBe("Deal 4 damage.");
      expect(nextCardsMap.minion_gamma.cardDesc.attributes).toMatchObject({ TAUNT: true });

      // Simulate concurrent unrelated inspector edit on `minion_untouched` after batch apply
      const afterConcurrentEdit: CardsMap = {
        ...nextCardsMap,
        minion_untouched: {
          ...nextCardsMap.minion_untouched,
          cardDesc: {
            ...nextCardsMap.minion_untouched.cardDesc,
            baseHp: 7,
          },
        },
      };

      // Revert batch -> restores `spell_beta` and removes `minion_gamma` while keeping `minion_untouched` at 7 HP!
      const { revertedCardsMap } = buildBatchRevertPatches(
        afterConcurrentEdit,
        baseCardsMap,
        Array.from(approved)
      );
      expect(revertedCardsMap.spell_beta).toEqual(baseCardsMap.spell_beta);
      expect(revertedCardsMap.minion_gamma).toBeUndefined();
      expect(revertedCardsMap.minion_untouched.cardDesc.baseHp).toBe(7);

      const head = {
        ...baseCardsMap,
        minion_alpha: {
          ...baseCardsMap.minion_alpha,
          cardDesc: { ...baseCardsMap.minion_alpha.cardDesc, baseManaCost: 3 },
        },
      };
      const propose = (fields: { baseHp?: number; baseManaCost?: number }) => ({
        ...baseCardsMap,
        minion_alpha: {
          ...baseCardsMap.minion_alpha,
          cardDesc: { ...baseCardsMap.minion_alpha.cardDesc, ...fields },
        },
      });
      expect(mergeCardEdits(baseCardsMap, propose({ baseHp: 4 }), head).minion_alpha.cardDesc)
        .toMatchObject({ baseHp: 4, baseManaCost: 3 });
      expect(mergeCardEdits(baseCardsMap, propose({ baseManaCost: 1 }), head).minion_alpha.cardDesc.baseManaCost)
        .toBe(1);
    } finally {
      global.fetch = originalFetch;
    }
  });

  test("lintCardDescriptionAlignment detects NullSpell stubs, missing keyword attributes, and Battlecry/Deathrattle mismatches", () => {
    const nullSpellFindings = lintCardDescriptionAlignment("spell_stub", {
      name: "Stub Blast",
      type: "SPELL",
      baseManaCost: 2,
      description: "Deal 3 damage.",
      spell: { class: "NullSpell" },
    });
    expect(nullSpellFindings.some((f) => f.code === "NULL_SPELL_STUB")).toBe(true);

    const kwFindings = lintCardDescriptionAlignment("minion_kw_missing", {
      name: "Keyword Sentinel",
      type: "MINION",
      baseManaCost: 5,
      baseAttack: 4,
      baseHp: 5,
      description: "Taunt, Elusive, Rush. Divine Shield, Lifesteal, Reborn.",
    });
    const kwMsgs = kwFindings.filter((f) => f.code === "MISSING_KEYWORD_ATTRIBUTE").map((f) => f.message);
    expect(kwMsgs).toHaveLength(6);
    expect(kwMsgs.join(" ")).toMatch(/TAUNT/);
    expect(kwMsgs.join(" ")).toMatch(/UNTARGETABLE_BY_SPELLS/);
    expect(kwMsgs.join(" ")).toMatch(/RUSH/);
    expect(kwMsgs.join(" ")).toMatch(/DIVINE_SHIELD/);
    expect(kwMsgs.join(" ")).toMatch(/LIFESTEAL/);
    expect(kwMsgs.join(" ")).toMatch(/REBORN/);

    // No false positives when keywords appear inside Opener/Battlecry effect text
    const effectOnly = lintCardDescriptionAlignment("minion_granter", {
      name: "Shield Granter",
      type: "MINION",
      baseManaCost: 3,
      baseAttack: 2,
      baseHp: 3,
      description: "Guard. Opener: Give a friendly minion Taunt, Divine Shield, and Reborn.",
      battlecry: { targetSelection: "FRIENDLY_MINIONS", spell: { class: "AddAttributeSpell", attribute: "TAUNT" } },
      attributes: { TAUNT: true, BATTLECRY: true },
    });
    expect(effectOnly).toEqual([]);

    // Mismatched Battlecry/Deathrattle declarations
    const orphanFindings = lintCardDescriptionAlignment("minion_orphan", {
      name: "Orphan Attrs",
      type: "MINION",
      baseManaCost: 2,
      baseAttack: 2,
      baseHp: 2,
      description: "Vanilla minion.",
      attributes: { BATTLECRY: true, DEATHRATTLES: true },
    });
    expect(orphanFindings.some((f) => f.code === "ORPHAN_BATTLECRY_ATTRIBUTE")).toBe(true);
    expect(orphanFindings.some((f) => f.code === "ORPHAN_DEATHRATTLE_ATTRIBUTE")).toBe(true);
  });

  test("extractLifecycleHooks identifies GameLogicPlugin hooks from exported script entry points", () => {
    expect(
      extractLifecycleHooks(["onCast", "onTurnStart", "onMinionSummoned", "helperFn", "onAfterDamage"])
    ).toEqual(["onTurnStart", "onMinionSummoned", "onAfterDamage"]);
  });
});
