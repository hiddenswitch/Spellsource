---
name: custom-mechanic-and-card
description: >-
  Author and test custom Spellsource cards, complex triggers, auras, ValueProviders, Discover pools,
  and custom Java/Groovy Spell classes using strict RED-to-GREEN TestBase.runGym verification in the
  isolated sandbox. Activate whenever designing a card with custom mechanics, triggers, scaling math,
  conditional effects, or new Spell behavior.
---

# Custom Mechanic & Card Engineering (RED-to-GREEN `runGym`)

Use this workflow whenever authoring or modifying a card with triggers, auras, conditional spells, dynamic `ValueProvider` scaling, `DiscoverSpell` filtering, or a custom Java/Groovy `Spell` subclass.

## Required Reference Files
Read via `skill_read` (or MCP `resources/read`) before writing intricate `SpellDesc` trees:
- `references/spelldesc-cookbook.md` — Canonical `battlecry` vs `deathrattle` shapes, `MetaSpell`, `EitherOrSpell`, `DiscoverSpell`, and `CardCostModifierSpell`.
- `references/triggers-auras-filters.md` — `hostTargetType` scoping, `targetPlayer` allegiance, `AuraDesc`, `EntityFilter`, and `AlgebraicValueProvider`.
- `references/rungym-assertions.groovy` — Deterministic `TestBase.runGym` Groovy test harness templates.

## Ordered Tool-Call Sequence

### Stage 1: Check Existing Catalogue Precedents
1. Call `inspect_project_and_catalogue` (`mode: "search_catalogue"`) to inspect how canonical Spellsource cards express similar triggers or `SpellDesc` combinations before inventing a custom Java `Spell`.
2. Prefer declarative `CardDesc` composition (`MetaSpell` + `ConditionalSpell` + `ValueProvider` + `TriggerDesc`) whenever canonical engine primitives express the mechanic cleanly.

### Stage 2: Author Canonical `CardDesc` + Explicit Tokens
Call `upsert_cards` (or `patch_project_state` for surgical RFC 6902 edits) obeying all structural invariants:
1. **`Opener:` (`battlecry`)**:
   - Wrapped object: `"battlecry": { "targetSelection": "NONE" | "ANY" | "MINIONS" | ..., "spell": { "class": "...", ... } }`.
   - Must set `"attributes": { "BATTLECRY": true }`.
2. **`Aftermath:` (`deathrattle`)**:
   - Unwrapped `SpellDesc`: `"deathrattle": { "class": "...", ... }` (NEVER wrap inside `{ "spell": ... }`!).
   - Must set `"attributes": { "DEATHRATTLES": true }`.
3. **Trigger Scoping (`trigger` / `triggers`)**:
   - Always set `"targetPlayer"` (`"SELF"`, `"OPPONENT"`, or `"BOTH"`) on `eventTrigger`.
   - When a trigger means *"Whenever THIS minion takes damage / attacks / is targeted"*, set `"hostTargetType": "IGNORE_OTHER_TARGETS"` (or `"IGNORE_OTHER_SOURCES"` when this minion must be the source). Omitting `hostTargetType` causes the trigger to fire globally for every minion on the board!
4. **Discover Hygiene (`DiscoverSpell`)**:
   - Always include `"spell": { "class": "ReceiveCardSpell" }` and `"excludeSource": true` so a Discover card never infinitely discovers itself.

### Stage 3: Write a Deterministic `TestBase.runGym` Sandbox Test
1. Attach a Groovy or Java JUnit test in `patch_project_state` (`/testsMap/<TestName>`) or pass `testsMap` directly to `validate_and_test_cards`.
2. Assert **both** positive trigger behavior AND negative boundary behavior (e.g., verify an enemy spell does NOT fire a `"targetPlayer": "SELF"` `AfterSpellCastedTrigger`, or verify `hostTargetType: "IGNORE_OTHER_TARGETS"` ignores damage dealt to a different minion).

### Stage 4: Custom Java/Groovy `Spell` Subclass (Only When Declarative `SpellDesc` Cannot Express It)
If the mechanic genuinely requires imperative `GameLogic` operations not covered by built-in `net.demilich.metastone.game.spells.*` classes:
1. Prototype and compile the `Spell` subclass (`extends Spell`, overriding `onCast(GameContext context, Player player, SpellDesc desc, Entity source, Entity target)`) inside the isolated `spellsource-users` sandbox via `validate_and_test_cards` (or workspace `execute_command` / custom spell experiment).
2. Verify `TestBase.runGym` assertions pass (`status: "PASSED"`).

### Stage 5: Visual Card Frame & Art Verification
1. Call `generate_card_art_variations` with a natural-English `-cv3` sprite brief (`count: 2..4`), then bind the chosen badge via `upsert_cards` (`artSelections`) so `<CardAuthoring />` renders the finished card frame immediately.
