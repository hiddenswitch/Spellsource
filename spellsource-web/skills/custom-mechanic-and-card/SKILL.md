---
name: custom-mechanic-and-card
description: Create, repair or test a card and its supporting rules. Covers CardDesc, tokens, targeting, triggers, auras, ValueProviders, tooltips and engine assertions.
---

# Cards and mechanics

## Find the smallest change that solves the problem

Use `run_workspace_python` to load a complete minion, spell or weapon from `/opt/spellsource-examples/catalogue/`. The paired Cinderplate card and tests live in `/opt/spellsource-examples/custom-mechanic-and-card/references/`. Inspect the relevant fields and reuse the files directly.

Read the selected card, its callers, tokens and existing tests with `inspect_project_and_catalogue`. Search `includeCatalogue: true` with a focused `query`, `spellClass` or `keywords` for a working precedent. Translate the request into one turn the player can take and the result they should see.

If “this keeps buffing the wrong unit” describes an existing card, reproduce the event with a bystander. Check who caused the event, who received it and where the spell applies. Patch the incorrect field, keep the key and replay the same turn. If the rule works but its state is invisible, improve the text, tooltip or status art.

## Write the card and its dependencies

Create with `upsert_cards` and `{summary, cards: [{cardKey, cardDesc}]}`. For a targeted edit use `patch_project_state` with `summary` and RFC 6902 `patches` under `/cards_map/<cardKey>/cardDesc/`. Preserve existing bindings. Resolve all referenced keys, including noncollectible tokens. Keep supplied names and give new characters short names without epithets.

Use `net.demilich.metastone.game.cards.desc.CardDesc`. Supply `name`, `type`, `heroClass`, `rarity`, `description`, `collectible`, `set` (normally `CUSTOM`) and `fileFormatVersion: 1`. Use the catalogue ID, the saved class UUID or `ANY` for neutral. For a new class see `new-hero-class`.

| Card | Required shape for ordinary plays |
| --- | --- |
| `MINION` | Integer `baseManaCost`, nonnegative `baseAttack` and positive `baseHp` |
| `WEAPON` | `baseManaCost`, `damage` and positive `durability` |
| `SPELL` or `HERO_POWER` | `baseManaCost`, `targetSelection` for the player’s choice and `spell` for the effect. Use `NONE` for an untargeted play. |

For a unit received into hand or deck, print cost/attack/health at the granted cost. For a summon print attack/health. Include the cost of a generated spell. Match printed keywords to attributes even when using catalogue wording.

| Player text | Attribute | Player text | Attribute |
| --- | --- | --- | --- |
| Guard | `TAUNT` | Hidden | `STEALTH` |
| Dash | `RUSH` | Dodge | `DIVINE_SHIELD` |
| Blitz / Charge | `CHARGE` | Toxic | `POISONOUS` |
| Lifedrain / Drain | `LIFESTEAL` | Extra Strike / Double Attack | `WINDFURY` |
| Elusive | `UNTARGETABLE_BY_SPELLS` | Reborn | `REBORN` |

## Express the rule

- [Spell composition](references/spelldesc-cookbook.md) shows an aimed Opener, Aftermath, sequences and choices. Set `attributes.BATTLECRY` and wrap the Opener’s `spell` with `targetSelection` inside `battlecry`. Set `attributes.DEATHRATTLES` and give `deathrattle` the direct SpellDesc.
- [Triggers, auras and filters](references/triggers-auras-filters.md) separates `sourcePlayer`, `targetPlayer` and `hostTargetType`. Choose the zone and lifetime. For a self-only event test another actor, the opposing side and the host.
- For Discover into hand, use `ReceiveCardSpell`, exclude the source and check the remaining pool for at least three distinct eligible choices.
- Prefer composition when existing effects express the rule. For a new SpellHost handler use `author-card-code`. A custom animation belongs in `spellsource-art`.

## Make state visible

For a shared keyword reuse the definition or add `tooltips` on a noncollectible `MISC_CONTENT` card or the CLASS. For example, `[{"keywords":["fuse"],"text":"<b>Fuse (X):</b> Counts down when advanced. At 0, triggers its effect."}]`. For a single card add the tooltip there and omit `keywords`.

Give player-visible enchantments an explicit `name` and `description`. Keep internal `RESERVED_INTEGER_1..4` and `RESERVED_BOOLEAN_1..4` names out of the text. For a hidden counter omit its description and show the value with `dynamicDescription` and `AttributeValueProvider`. For a persistent status use `art.statusIcon` and `art.statusVisualJson` on the enchantment or applying spell. Use `spellsource-art` for the status drawing and for finishing unpublished project cards.

## Verify the interaction

Use `execute_sandbox_check` with `groovyOrJavaTest: {testKey, language: "GROOVY", source}`. Adapt the [runGym assertions](references/rungym-assertions.groovy) to the real keys. Assert both the intended result and the unaffected case. Iterate with `fuzzGames: 0`, then run the default five smoke games. Set `groovyOrJavaTest.commitToProject: true` to save a passing regression test. Report the observed result and remaining limits.
