---
name: rogue-boss-and-treasures
description: >-
  Design and verify a Spellsource Rogue boss, passive treasure or complete single-player encounter.
  Connect a boss and hero power to a saved RogueEncounterSpec and offer a playable test when requested.
---

# Rogue bosses and passive treasures

Start with the requested piece. A treasure needs one memorable rule. A boss needs a signature threat, a way to see it coming and a way to respond. Add a full deck, scaling or a reward pool when the encounter calls for it. Reuse project and catalogue cards. If the intended difficulty or run stage would change the design and is unclear, ask a focused question. Keep supplied names. Give invented bosses a short name without an epithet.

Use `inspect_project_and_catalogue` to check the active encounter and available keys. Read `references/rogue-encounter-template.json` for a complete `upsert_cards` example with a short test deck. Adapt the parts in scope and preserve any other encounter fields.

## Author the cards

Use `upsert_cards` with `summary` and `cards: [{cardKey, cardDesc}]`. Boss and treasure cards are noncollectible.

1. **Boss power** (`hero_power_boss_<slug>`). Use `HERO_POWER` with `baseManaCost`, `targetSelection` and `spell`. A 0–2 Lun cost usually lets the boss demonstrate the encounter’s rule early. Test both the threat and its counterplay.
2. **Boss hero** (`hero_boss_<slug>`). Use `HERO`, point `heroPower` at the power key and set matching `baseHp` and `attributes.MAX_HP`.
3. **Scaling**. When needed, use an `ENCHANTMENT` with a real `onInitialized` spell to remove itself and apply the chosen level’s starting Health, Armor or Lun. Check the catalogue’s `level_1` through `level_8` examples. The level number alone does not apply a rule.
4. **Passive treasure**. Use an `equipment_` key, `ENCHANTMENT`, `attributes.EQUIPMENT: true` and a concise `Passive:` description. For a persistent aura or trigger, follow `equipment_unit_buff`. Its `PreGameStartTrigger` attaches the enchantment to `FRIENDLY_PLAYER` and removes the deck copy. For a starting bonus, use `onInitialized`. Ensure the description promises only the implemented rule.

For a new keyword, use `custom-mechanic-and-card` for shared tooltips and readable enchantment names.

## Connect the encounter

For a fresh encounter, supply `encounterSpec` alongside `cards`. For an existing encounter, use `patch_project_state` with `summary` and precise `patches` under `/encounter_spec`. The editor stores `bossHeroCardKey`, `bossHeroPowerCardKey` and `scalingEnchantmentCardKey`. Also set `bossHeroCardId`, `bossHeroClass` and `scalingEnchantmentCardId` for the match engine. Keep the IDs in sync with the editor keys. The hero’s `heroPower` supplies the power at initialization. Omit `bossHeroPowerCardId` for a custom hero because supplying both creates a duplicate power.

Supply `bossDeckCardIds` with one verified ID per copy. Use a full 30-card list for a full-length fight if appropriate. Keep scaling separate so it runs once. Optional fields include `seed`, `encounterLevel`, `rewardTreasureCardKeys` and `rogueChoiceCardKeys`. For tests, account for draft equipment automatically added to the player’s deck.

## Verify and play

Run `execute_sandbox_check` with a focused `runGym` test and smoke games. Check the boss’s opening stats, power targets and treasure behavior. Follow `spellsource-art` to assign finished sprites and attach reviewed `build_spell_vfx` effects to the unpublished project cards you create for the encounter.

When the designer wants a playable encounter, use `manage_game_session` with `operation: "start_match"` and `mode: "ROGUE_ENCOUNTER"`. Omit `scenario` so the saved encounter loads. Play starts when the designer presses the button. After launch use `inspect_state` to check the actual boss, legal actions and passives. Use `submit_rogue_treasure` with `cardKey` only for an explicit submission for review. It does not select an in-game reward.
