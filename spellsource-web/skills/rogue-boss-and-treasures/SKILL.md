---
name: rogue-boss-and-treasures
description: >-
  Author complete Spellsource single-player Rogue dungeon-run boss encounters: asymmetric non-collectible
  boss HERO, signature boss HERO_POWER, scaling difficulty ENCHANTMENT (onInitialized), 30-card boss deck,
  passive equipment_* treasures (EQUIPMENT: true), RogueEncounterSpec wiring, and live ROGUE_ENCOUNTER playtest.
  Activate whenever the user asks to create a boss fight, PvE dungeon encounter, or Rogue passive treasures.
---

# Rogue Boss Encounter & Passive Treasures Authoring

Follow this end-to-end sequence to build a replayable Spellsource single-player Rogue boss encounter with asymmetric hero mechanics, difficulty scaling, and draftable passive treasures.

## Required Reference Files
- `references/rogue-encounter-template.json` — Complete JSON blueprint for boss `HERO`, `HERO_POWER`, scaling `ENCHANTMENT`, `equipment_*` passive treasures, and `/encounterSpec`.

## Ordered Tool-Call Sequence

### Stage 1: Author Boss Triad + Boss-Exclusive Cards + Passive Treasures
Call `upsert_cards` with `"collectible": false` on all boss and treasure artifacts:
1. **Boss Hero Power (`hero_power_boss_<slug>`)**:
   - `"type": "HERO_POWER"`, `"collectible": false`, `"baseManaCost": 0..2`.
   - For relentless bosses, add `"passiveTriggers"` or a 0-mana board-warping puzzle power that telegraphs clear counterplay.
2. **Boss Hero (`hero_boss_<slug>`)**:
   - `"type": "HERO"`, `"heroPower": "hero_power_boss_<slug>"`, `"collectible": false`, `"attributes": { "HP": 40, "MAX_HP": 40 }`.
3. **Difficulty Scaling Enchantment (`enchantment_boss_<slug>_scaling`)**:
   - `"type": "ENCHANTMENT"`, `"collectible": false`, wired with `"trigger"` or `"aura"` so higher Rogue run depths (`encounterLevel`) scale boss armor, minion stats, or starting board threats.
4. **Draftable Rogue Passive Treasures (`equipment_<slug>`)**:
   - Key MUST start with `equipment_`.
   - `"type": "ENCHANTMENT"`, `"collectible": false`, `"attributes": { "EQUIPMENT": true }`.
   - Rules text begins with `"Passive:"` and defines either a continuous `"aura"` (e.g., `CardCostModifierAura`, `BuffAura`) or `"trigger"` (e.g., `TurnStartTrigger`, `AfterSpellCastedTrigger`).
5. **Custom Boss Mechanics**: Follow `custom-mechanic-and-card` for `MISC_CONTENT` keyword tooltips and explicit enchantment `"name"`/`"description"`.

### Stage 2: Wire `/encounterSpec` onto the Project Revision
Call `patch_project_state` (`mode: "json_patch"`) to add or replace `/encounterSpec` with:
- `bossHeroCardKey`: `"hero_boss_<slug>"`
- `bossHeroPowerCardKey`: `"hero_power_boss_<slug>"`
- `bossDeckCardKeys`: 30 card keys combining boss-signature cards and synergistic catalogue cards
- `onInitializedEnchantmentKeys`: `["enchantment_boss_<slug>_scaling"]`
- `passiveEquipmentRewardPool`: 3+ `equipment_*` passive treasure keys
- `encounterLevel` (`1..8`), `startingBossArmor`, and `aiDifficulty`

### Stage 3: Validate Cards & Run Sandbox Boss Check
1. Call `execute_sandbox_check` (`fuzzGames: 5`) to confirm the boss hero, hero power, enchantments, passive `equipment_*` cards, `MISC_CONTENT` tooltips, and boss deck cards all pass `CardValidation` and `DescBytecodeCompiler` (`status: "PASSED"`).

### Stage 4: Generate Boss & Treasure Pixel Art & Spell VFX
Follow the `spellsource-art` skill:
- For spells and hero powers, call `build_spell_vfx` with the card key, effect category, and colors.
- For the boss hero, minions, tokens, and passive equipment relics, call `run_comfy_workflow` (`preset: "krea2-pixel"` or `"krea2-pixel-ref"`).

### Stage 5: Launch Live `ROGUE_ENCOUNTER` Playtest & Test Treasure Draft
1. Call `manage_game_session` (`operation: "start_match"`, `mode: "ROGUE_ENCOUNTER"`) to spawn the boss encounter with its active `onInitialized` enchantments.
2. Inspect legal actions (`operation: "inspect_state"`), verify passive triggers fire across turns, and test post-encounter treasure selection via `operation: "select_rogue_reward"`.
