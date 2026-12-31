---
name: custom-mechanic-and-card
description: >-
  Author and test a Spellsource card using CardDesc, triggers, auras, ValueProviders, Discover pools,
  tokens and enchantments. Use author-card-code for custom SpellHost handlers.
---

# Custom mechanics and cards

Build the requested card and its necessary tokens or rules. Give each card a clear purpose and a concise name. For a new named character, use the name alone without an appended title or epithet. Keep names supplied by the designer. If a choice changes who gets an effect, when it expires or which zone it uses, check the brief and project first. Ask one focused question if the answer still matters. Leave related cycles and extra cards for a requested expansion.

## References

Use `skill_read` or MCP `resources/read` for the relevant example.
- `references/spelldesc-cookbook.md` — Canonical `battlecry` vs `deathrattle` shapes, `MetaSpell`, `EitherOrSpell`, and `DiscoverSpell`.
- `references/triggers-auras-filters.md` — `hostTargetType` scoping, `targetPlayer` allegiance, `AuraDesc`, `EntityFilter`, and `AlgebraicValueProvider`.
- `references/rungym-assertions.groovy` — Deterministic `TestBase.runGym` Groovy test harness templates.

## Check catalogue precedents
1. Use `inspect_project_and_catalogue` with `includeCatalogue: true` and a focused `query`, `spellClass` or `keywords` filter. Check existing project cards and the printed rules of the closest precedent.
2. Prefer declarative `CardDesc` composition (`MetaSpell` + `ConditionalSpell` + `ValueProvider` + `TriggerDesc`) whenever canonical engine primitives express the mechanic cleanly.

## Author the CardDesc and required tokens

Call `upsert_cards` with `summary` and `cards: [{cardKey, cardDesc}]`. Reuse stable keys, mark tokens noncollectible and check references. Use `patch_project_state` with `summary` and `patches` for a narrow RFC 6902 edit.

1. **`Opener:`** wraps its spell. For an aimed Opener, use `"battlecry": {"targetSelection": "ENEMY_MINIONS", "spell": {"class": "DamageSpell", "value": 2}}` and set `attributes.BATTLECRY` to `true`. Use `"NONE"` for an untargeted Opener.
2. **`Aftermath:`** takes the effect directly. Use `"deathrattle": {"class": "BuffSpell", "target": "FRIENDLY_HERO", "armorBonus": 4}` and set `attributes.DEATHRATTLES` to `true`.
3. **Trigger scope (`trigger` or `triggers`)**
   - Scope the relevant side of `eventTrigger`. For example, `sourcePlayer: "SELF"` restricts `AfterSpellCastedTrigger` to your casts, while `targetPlayer: "SELF"` restricts `DamageReceivedTrigger` to damage on your side. Use `OPPONENT` or `BOTH` as the rule requires.
   - For “this minion takes damage” use `hostTargetType: "IGNORE_OTHER_TARGETS"`. For “this minion attacks” use `"IGNORE_OTHER_SOURCES"`. Without the host check, other matching actors can also trigger it.
4. **Discover (`DiscoverSpell`)**
   - For the usual add-to-hand effect, include `"spell": { "class": "ReceiveCardSpell" }` and `"excludeSource": true`. Check that the pool can offer at least three distinct eligible cards.
5. **Tooltips**
   - For a shared keyword such as `Fuse`, `Rig` or `Web`, reuse its definition or author one `MISC_CONTENT` card in `cardsMap` (e.g. `misc_tooltip_fuse`) with `"type": "MISC_CONTENT"`, `"collectible": false`, and `"tooltips": [{ "keywords": ["fuse"], "text": "<b>Fuse (X):</b> Counts down when advanced. At 0, triggers its effect." }]`. The server automatically attaches matching keyword tooltips to every card, minion, weapon, hero power, and enchantment whose text uses that keyword.
   - For a one-off card-specific explanation (such as summarizing a summoned token on a spell), add `"tooltips": [{ "text": "<b>Rat Hatch:</b> 0/3 Rig. Fuse 2: Summon three Tin Rats." }]` directly on that card (`keywords` omitted or empty).
6. **Enchantments and status art**
   - Always set explicit `"name"` and `"description"` on player-visible `ModifyAttributeSpell` / `AddAttributeSpell` / `AddEnchantmentSpell` effects (e.g., `"name": "Fuse", "description": "Fuse -1."` or `"name": "Webbed", "description": "Can't attack until freed."`) instead of relying on auto-inferred attribute names.
   - Keep internal bookkeeping attributes (`RESERVED_INTEGER_1..4`, `RESERVED_BOOLEAN_1..4`) out of player text. Name and describe visible changes. For a hidden inline counter, omit `description` and show its value on the card with `dynamicDescription` and `AttributeValueProvider`.
   - For persistent custom status effects (e.g., `Web`, `Vines`, `Chains`, `Runes`, `Burn`), set `"art": { "statusIcon": "...", "statusVisualJson": "{ ... StatusVisualSpec v1.0 ... }" }` on the `ENCHANTMENT` card (or the spell applying it) to render custom 50 PPU outlines (`Solid`, `SegmentedDashes`, `Beveled2px`) and patterned semi-translucent overlays (`TensionStrands`, `ClothFolds`, `GlacialFacets`, `TiledPattern`) with an optional `luauCompanion` pixel-art script. Verify faces and weapons stay readable.

## Verify the behavior

Use `execute_sandbox_check` with `groovyOrJavaTest: {testKey, language: "GROOVY", source}`. Start from `references/rungym-assertions.groovy` or a Java JUnit 5 `TestBase` test. Assert the effect and an unaffected case with diagnostic messages. For example, hit a bystander before the host and verify only the second hit fires the host’s trigger. Iterate with `fuzzGames: 0`, then run the default five smoke games. Set `groovyOrJavaTest.commitToProject: true` for a lasting test. Report the actual result.

When declarative effects cannot express the rule, follow `author-card-code` to compile and bind the handler. Rerun the same test against the saved module. Use `search_spellsource` and `read_spellsource_source` for signatures. Keep reflection and diagnostic probes out of tests.

## Art and playback

Follow `spellsource-art` for card art, statuses and animations. For unpublished project cards and tokens, assign finished art by default. Choose the strongest suitable `run_comfy_workflow` sprite and pass its badge to `upsert_cards` with `cards[].assignBadgeOrArtHash`. Attach reviewed spell and hero power effects or a minion’s `actorEvents` using `build_spell_vfx`. Preserve existing art and bindings when editing mechanics. Verify the result in the appropriate card frame or battlefield view.
