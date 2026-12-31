---
name: set-skeleton-and-bulk-balance
description: >-
  Plan or audit a requested set, mini-set or multi-class cycle. Use the design skeleton, ASFAN and
  Common complexity checks to target gaps and apply scoped balance changes.
---

# Set planning and bulk balance

Distinguish a request to assess the set from a request to change it. For ideas or an audit, report concrete options and leave the project unchanged. To improve a set, reproduce the problem with its existing cards, then edit or fill the specific gaps. Respect requested counts and formats. A new class starts in `new-hero-class`.

If the set only works with a particular Rare, check which cheap cards enable the theme and which only reward it. Try an opener without the rare. Turning a narrow payoff into a useful setup card may solve the problem within the same set size.

See the [slot matrix, theme frequency and patch example](references/asfan-and-skeleton-matrix.md).

## Audit the current set

Call `inspect_project_and_catalogue` with `includeAnalytics: true`. Set `analyticsThemes` to the requested mechanics and `cycleCardKeys` to the cards being compared. Review the following.

- Mana curve, type and rarity distribution by class.
- Common complexity flags, including text over 24 words, nested effects and multiple triggers.
- Expected theme frequency per five cards (ASFAN) and the balance of enablers and payoffs.
- Unresolved tokens or narrow Discover pools with fewer than three eligible options.

Treat these as diagnostics. A small package may be intentionally asymmetric. Check the actual rules of the flagged cards before changing them.

## Fill only the gaps in scope

Use slot codes such as `C-M1` or `R-S1` to track class, rarity, mana and purpose. Give every addition a distinct play pattern. For a requested cycle, compare costs, rarity and strength across classes while keeping their play styles distinct. Use `custom-mechanic-and-card` for rules and shared tooltips. Save related cards together with `upsert_cards`. Finish unpublished project cards with `spellsource-art`. Keep balance-only changes scoped to the rules.

## Apply scoped changes

Check the affected keys first. Supply a `summary` with `patch_project_state` and choose the appropriate input.

- Use `batchTransform` for one uniform edit. Its `filter` accepts `heroClass`, `type`, `rarity`, `race` and `query`. An omitted filter matches every project card. Use `adjustManaCost`, `adjustAttack`, `adjustHp` or `setFields`.
- For specific card keys or different changes per card, use `patches` with RFC 6902 `add`, `replace`, `remove`, `copy` or `move` operations on `/cards_map/<cardKey>/cardDesc/...`. Preserve unrelated fields, artwork and scripts.

## Recheck the result

Repeat the audit using the same filters. Recheck both the weak and strong openings with `execute_sandbox_check`. Confirm the changed keys and compare results before and after. Report observed differences and remaining concerns. Smoke games can expose errors but cannot establish competitive balance.
