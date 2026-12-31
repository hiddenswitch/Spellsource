---
name: set-skeleton-and-bulk-balance
description: >-
  Plan or audit a requested set, mini-set or multi-class cycle. Use the design skeleton, ASFAN and
  Common complexity checks to target gaps and apply scoped balance changes.
---

# Set planning and bulk balance

Match the size of the brief. If a designer wants a few ideas, develop a few distinct, playable cards. Expand into a full set or a cycle only when requested. For a large brief, agree on any missing scope that changes the work, such as the classes or format. Respect explicit counts. An audit alone leaves the project unchanged.

Use `references/asfan-and-skeleton-matrix.md` for an optional ten-slot example, theme density math and a patch example.

## Audit the current set

Call `inspect_project_and_catalogue` with `includeAnalytics: true`. Set `analyticsThemes` to the requested mechanics and `cycleCardKeys` to the cards being compared. Review the following.

- Mana curve, type and rarity distribution by class.
- Common complexity flags, including text over 24 words, nested effects and multiple triggers.
- Expected theme frequency per five cards (ASFAN) and the balance of enablers and payoffs.
- Unresolved tokens or narrow Discover pools with fewer than three eligible options.

Treat these as diagnostics. A small package may be intentionally asymmetric. Check the actual rules of the flagged cards before changing them.

## Fill only the gaps in scope

Use slot codes such as `C-M1` or `R-S1` to track class, rarity, mana and purpose. Give every addition a distinct play pattern. Use short names without epithets for new characters. For a requested cycle, compare costs, rarity and strength across classes while keeping their play styles distinct. Save coherent, reviewable groups with `upsert_cards` (`summary` and `cards`) and reuse shared `MISC_CONTENT` tooltips from `custom-mechanic-and-card`. For new unpublished project cards, follow `spellsource-art` to assign finished sprites and attach reviewed effects. Keep balance-only changes scoped to the rules.

## Apply scoped changes

Check the affected keys first. Supply a `summary` with `patch_project_state` and choose the appropriate input.

- Use `batchTransform` for one uniform edit. Its `filter` accepts `heroClass`, `type`, `rarity`, `race` and `query`. An omitted filter matches every project card. Use `adjustManaCost`, `adjustAttack`, `adjustHp` or `setFields`.
- For specific card keys or different changes per card, use `patches` with RFC 6902 `add`, `replace`, `remove`, `copy` or `move` operations on `/cards_map/<cardKey>/cardDesc/...`. Preserve unrelated fields, artwork and scripts.

## Recheck the result

Repeat the same audit and compare the affected cards. Exercise changed interactions with a focused `runGym` test. Run `execute_sandbox_check` (five smoke games by default, or `fuzzGames: 8` for a wider sweep). Report observed results, unresolved issues and the saved revision. Smoke games can expose errors but cannot establish competitive balance.
