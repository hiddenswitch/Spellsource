---
name: new-hero-class
description: >-
  Create or revise a playable Spellsource class around a thematic mechanic, linked hero and power,
  and a few interacting cards. Also use for class foundations in a sample matchup or hand.
---

# New Hero Class End-to-End Authoring

## Choose the scope
- **A class** means a new mechanic that fits the theme, a linked class, hero and power, and usually three to five playable cards that explore it. Make this first version worth playing on its own. Keep room for the designer to revise or expand it.
- **A sample matchup** needs the class foundations and just the cards needed for the scene. Reuse existing content where it fits. Give new cards art and effects, validate them and stage the position in Unity.
- **A revision** keeps existing keys and links. Change only the requested parts. If the goal remains ambiguous after checking the project, ask one focused question.

## Find a decision that feels like the class
1. Inspect the active revision with `inspect_project_and_catalogue`. Search with `includeCatalogue: true` and a focused `query`, `keywords` or `spellClass`. Find the closest existing mechanic, a card that might interact with it and an answer available to the other side.
2. Turn a specific action from the theme into a repeated choice. Identify what the player sees, what they risk, when it resolves and how an opponent can intervene. A keyword alone does not create a new decision.
3. Let the power introduce the choice. Give one card a way to set it up, one a payoff and another a reason to play differently. Check what each does on an empty board and without its best partner. Use concise names without epithets. Keep designer and catalogue names intact.

For example, a bell keeper can ring a bell now for a small reward or leave a vulnerable bell in play to grow louder. A guard protects it, a spell rings it early to damage a threatening minion, and another card rewards a bell that survives until dawn. An opponent can break it first. Choose a different decision for a different theme. Verify that the timing works in Spellsource before writing the text.

## Connect the cards
Read [the class template](references/class-triad-template.json) with `skill_read` for the shape of the links. Replace its names, rules and IDs. Use [color ramps](references/class-color-ramps.json) if useful. Color never identifies a class.

1. For a new class choose a unique key such as `class_chronomancer`. Use that key as the temporary `heroClass` across the first `upsert_cards` call. Supply `summary` and `cards: [{cardKey, cardDesc}]`. Include all three linked records in that revision.

   | Record | Link and defaults |
   | --- | --- |
   | `hero_power_<slug>` | `HERO_POWER`, 2 mana, noncollectible, explicit `targetSelection` and `spell` |
   | `hero_<slug>` | `HERO`, noncollectible, 30 HP and MAX_HP, `heroPower` points to the power key |
   | `class_<slug>` | `CLASS`, collectible, FREE, `hero` points to the hero key, `art` holds the ramp |

2. Read the committed CLASS card’s assigned `heroClass` UUID. Reuse it for every subsequent class card, filter, encounter and deck. For an existing class start with its committed UUID. Neutral cards use `ANY`.
3. Write the interacting cards and any missing noncollectible tokens. Use `custom-mechanic-and-card` for the engine rules, tooltips on CLASS or MISC_CONTENT and visible enchantments. Use `author-card-code` if a rule needs a scripted handler. Resolve every token and check that Discover has three distinct eligible choices and cannot select itself.

## Verify the play pattern
Compare costs against the cards you found. Use [stat and complexity guidance](references/nwo-and-team5-budgets.md) for a sanity check. For a requested larger set use `set-skeleton-and-bulk-balance` and inspect `includeAnalytics` with `analyticsThemes`. Expansion slots and pack frequencies do not determine the size of a class prototype.

Use `execute_sandbox_check` with a focused `groovyOrJavaTest` to exercise the power and at least one follow-up in the engine. Assert the intended result and the opponent’s counterplay or a boundary case. Run the smoke games. Check test results as well as compilation. Fix errors with `upsert_cards` or `patch_project_state` and retest.

## Present the first version
Use `spellsource-art` to keep hero, token, card sprites and casts coherent. For unpublished project cards in the class or sample scene, assign the strongest suitable sprites and attach reviewed effects by default. Verify the revision before staging the turn. Respect narrower briefs and leave published art unchanged unless explicitly authorized. Use `live-playtest-and-rebalance` to stage a requested board or playable test, with both sides and opening hands chosen to expose the decision. Use the recorded Unity player to demonstrate a specific action.

Explain how a short turn works, how an existing card changes the choice and which pieces were verified. Leave publishing, expansion and starter decks for explicit requests.
