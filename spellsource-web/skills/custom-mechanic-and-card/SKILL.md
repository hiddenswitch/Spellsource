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
1. Attach a Groovy `runGym { context, player, opponent -> ... }` script (preferred—all `TestBase` helpers are pre-bound) or Java `extends TestBase` JUnit 5 `@Test` class via `execute_sandbox_check` (`groovyOrJavaTest`, setting `commitToProject: true` for lasting regression tests).
2. Always include diagnostic messages on assertions (`assert actual == expected : "expected ..., got ${actual}"`). Never abuse `execute_sandbox_check` with throwaway reflection tests or deliberate `throw`s to inspect engine/proto schemas—use `search_spellsource` + `read_spellsource_source` instead.
3. Assert **both** positive trigger behavior AND negative boundary behavior (e.g., verify an enemy spell does NOT fire a `"targetPlayer": "SELF"` `AfterSpellCastedTrigger`, or verify `hostTargetType: "IGNORE_OTHER_TARGETS"` ignores damage dealt to a different minion).
4. Pass `fuzzGames: 0` while iterating rapidly on a single `runGym` test, then run default smoke fuzzing (`fuzzGames: 5`) before final sign-off.

### Stage 4: Coherent Scripted Spells & Dynamic Enchantments (`compile_card_script`)
When a mechanic genuinely requires multi-zone iteration, custom targeting math, or dynamic per-match counters/rules not covered by declarative `SpellDesc` primitives:
1. Call `compile_card_script` (`language: "groovy" | "java" | "assemblyscript"`, `moduleId`, `source`, `cardKey`, `bindSlot: "auto" | "spell" | "battlecry" | "deathrattle"`, `persistToProject: true`).
2. Author handlers against the unified 20-method `SpellHost` capability API (receiving opaque frame-relative entity handles `1..N`, never raw engine references):
   - **Groovy / Java (Path 1 — Closed-World Verified JVM Bytecode)**:
     `static void onCast(SpellHost api, int playerId, int sourceId, int targetId, int value)`
   - **AssemblyScript (Path 2 — Soroban-Metered Chicory WebAssembly AOT)**:
     `export function onCast(api: SpellHost, playerId: i32, sourceId: i32, targetId: i32, value: i32): void`
3. Never request new `Attribute` enum values for bespoke card state! Instead, attach a dynamic `ScriptEnchantment` via `api.ensureEnchantment(playerId, hostHandle, tag, eventType, "moduleId/onTrigger")` and track state with `api.addEnchantmentCounter(enchHandle, key, delta)` / `api.getEnchantmentCounter(hostHandle, tag, key)` (including `"rule:extra_hand_cards"` on `api.playerEntity(playerId)` for dynamic hand-size bonuses).
4. Run `validate_and_test_cards` (which automatically hydrates all persisted `scriptModule` artifacts into the sandbox `CardScriptRegistry`) and verify `TestBase.runGym` assertions pass (`status: "PASSED"`).

### Stage 5: Visual Card Frame & Art Verification
For spells and hero powers, call `build_spell_vfx` with the card key, effect category and colors. Generate sprite proposals for heroes, minions and equipment.

1. Call `generate_card_art_variations` with a natural-English `-cv3` sprite brief (`count: 2..4`), then bind the chosen badge via `upsert_cards` (`artSelections`) so `<CardAuthoring />` renders the finished card frame immediately.
