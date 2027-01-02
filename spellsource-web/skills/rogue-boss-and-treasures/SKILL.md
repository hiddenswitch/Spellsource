---
name: rogue-boss-and-treasures
description: >-
  Design and verify a Spellsource Rogue boss, passive treasure or complete single-player encounter.
  Connect a boss and hero power to a saved RogueEncounterSpec and offer a playable test when requested.
---

# Rogue bosses and passive treasures

Start from the encounter the player faces. Inspect its saved `encounterSpec`, cards and power with `inspect_project_and_catalogue`. When a designer wants an easier opening, check the initial resources, scaling and early draws. Changing one boss’s starting Armor may solve it without weakening a card shared across encounters.

A boss needs a recognizable threat, a warning and a response. A treasure needs one memorable rule. For a new encounter adapt the [complete example with a short test deck](references/rogue-encounter-template.json). For a revision preserve unrelated fields. Keep supplied names and use short names for new bosses.

Use the files under `/opt/spellsource-examples/rogue-boss-and-treasures/references/` directly in workspace Python. The linked examples remain available on earlier workers.

## Author the cards

Keep boss and treasure cards noncollectible. Use `custom-mechanic-and-card` for rules and shared tooltips.

1. **Boss power** (`hero_power_boss_<slug>`). Use `HERO_POWER` with `baseManaCost`, `targetSelection` and `spell`. A 0–2 Lun cost usually lets the boss demonstrate the encounter’s rule early. Test both the threat and its counterplay.
2. **Boss hero** (`hero_boss_<slug>`). Use `HERO`, point `heroPower` at the power key and set matching `baseHp` and `attributes.MAX_HP`.
3. **Scaling**. When needed, use an `ENCHANTMENT` with a real `onInitialized` spell to remove itself and apply the chosen level’s starting Health, Armor or Lun. Check the catalogue’s `level_1` through `level_8` examples. The level number alone does not apply a rule.
4. **Passive treasure**. Use an `equipment_` key, `ENCHANTMENT`, `attributes.EQUIPMENT: true` and a concise `Passive:` description. For a persistent aura or trigger, follow `equipment_unit_buff`. Its `PreGameStartTrigger` attaches the enchantment to `FRIENDLY_PLAYER` and removes the deck copy. For a starting bonus, use `onInitialized`. Ensure the description promises only the implemented rule.

## Connect the encounter

For a fresh encounter, supply `encounterSpec` alongside `summary` and `cards` in `upsert_cards`. For an existing encounter, use `patch_project_state` with `summary` and precise `patches` under `/encounter_spec`. The editor stores `bossHeroCardKey`, `bossHeroPowerCardKey` and `scalingEnchantmentCardKey`. Also set `bossHeroCardId`, `bossHeroClass` and `scalingEnchantmentCardId` for the match engine. Keep the IDs in sync with the editor keys. The hero’s `heroPower` supplies the power at initialization. Omit `bossHeroPowerCardId` for a custom hero because supplying both creates a duplicate power.

Supply `bossDeckCardIds` with one verified ID per copy. Use a full 30-card list for a full-length fight if appropriate. Keep scaling separate so it runs once. Optional fields include `seed`, `encounterLevel`, `rewardTreasureCardKeys` and `rogueChoiceCardKeys`. For tests, account for draft equipment automatically added to the player’s deck.

## Verify and play

Use `execute_sandbox_check` to test the power with and without an eligible target. Check starting stats, scaling and whether the passive applies exactly once. Use `spellsource-art` to finish unpublished project cards. Show the boss’s warning while the player can still act.

When the designer wants a playable encounter, use `manage_game_session` with `operation: "start_match"` and `mode: "ROGUE_ENCOUNTER"`. Omit `scenario` so the saved encounter loads. Play starts when the designer presses the button. After launch use `inspect_state` to check the actual boss, legal actions and passives. Use `submit_rogue_treasure` with `cardKey` only for an explicit submission for review. It does not select an in-game reward.
