---
name: new-hero-class
description: Create or revise a class, its hero, power and first playable cards. Use for missing class foundations in a sample matchup.
---

# New Hero Class End-to-End Authoring

Use the files under `/opt/spellsource-examples/new-hero-class/references/` directly in workspace Python. The linked examples remain available on earlier workers.

## Find the decision the player makes

Start with the theme and the active revision. Use `inspect_project_and_catalogue` with `includeCatalogue: true` and a focused `query`, `keywords` or `spellClass`. Find the closest existing mechanic, a possible partner and an answer. What choice will make this class feel different? What can the opponent see and do about it?

- **A class.** Build a thematic new mechanic, a linked class, hero and power, and usually three to five interacting cards. Let the power teach the choice. Include setup, payoff and a reason to play differently. Avoid epithets in new names.
- **A revision.** Keep the existing identity and links. If a payoff rarely happens, try the power with an ordinary opening hand. Improve access to the setup or change the payoff window where the sequence actually breaks.
- **A sample matchup.** Reuse fitting cards. Create any missing foundations and just the cards needed for the scene. Leave further expansion and saved decks for a request.

A bell keeper can ring a bell now for a small reward or leave a vulnerable bell in play to grow louder. A guard protects it, a spell rings it early to damage a threatening unit, and another card rewards a bell that survives until dawn. An opponent can break it first. Test the timing before committing to the wording.

## Connect the records

The [class template](references/class-triad-template.json) maps keys to descriptors. For `upsert_cards` turn each needed entry into `{cardKey, cardDesc}` in `cards` and supply `summary`. Replace sample names, rules and IDs. Include a token only if another rule uses it.

1. For a new class choose a unique key like `class_chronomancer`. Use that key as `heroClass` throughout the first batch. Include the three linked records together.

   | Record | Link and defaults |
   | --- | --- |
   | `HERO_POWER` | Noncollectible, usually 2 Lun, explicit `targetSelection` and `spell` |
   | `HERO` | Noncollectible, 30 HP and `MAX_HP`, `heroPower` points to the power key |
   | `CLASS` | Collectible, FREE, `hero` points to the hero key, `art` holds the [color ramp](references/class-color-ramps.json) |

2. Read the saved CLASS card’s `heroClass` UUID. Reuse it for subsequent cards, filters, decks and encounters. For an existing class use its current ID from the start. Color is independent of identity.
3. Use `custom-mechanic-and-card` for the linked rules, noncollectible tokens, shared tooltip and visible state. For a larger requested set use `set-skeleton-and-bulk-balance`.

## Prove the choice works

Compare costs with the precedents and [stat and complexity guidance](references/nwo-and-team5-budgets.md). Test the power into a follow-up, an opening without the ideal draw and an opposing answer. Exercise the choice in the engine, including the point at which the opponent can intervene.

Use `spellsource-art` to finish the family of sprites and casts for unpublished project cards. Give the player a visual cue they can recognize from the power to the payoff. Stage a requested position with `live-playtest-and-rebalance`. Explain one short turn and how an existing card changes the decision.
