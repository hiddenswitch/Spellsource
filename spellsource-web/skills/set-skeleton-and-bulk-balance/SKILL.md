---
name: set-skeleton-and-bulk-balance
description: >-
  Plan, audit, and bulk-rebalance multi-card Spellsource expansion sets or multi-class packages using
  MTG Nuts & Bolts design skeletons, ASFAN mechanic density math, signpost cycle symmetry, batch RFC 6902
  spreadsheet transforms (patch_project_state), and sandbox fuzz smoke testing. Activate whenever designing
  a card set, mini-set, multi-class cycle, or performing bulk stat/mana/keyword rebalancing.
---

# Expansion Set Skeleton, ASFAN Density & Bulk Rebalancing

Use this workflow when planning a multi-card set or mini-set, designing symmetric multi-class signpost cycles, auditing ASFAN keyword frequency, or applying bulk balance sweeps across `cardsMap`.

## Required Reference Files
- `references/asfan-and-skeleton-matrix.md` — Slot allocation matrix (`Class × Rarity × Type × Mana`), ASFAN calculation table, signpost cycle symmetry rules, and `patch_project_state` batch transform recipes.

## Ordered Tool-Call Sequence

### Stage 1: Baseline Audit of the Active Set Skeleton
1. Call `inspect_project_and_catalogue` (`mode: "design_audit"`, `primaryKeywords: [...]`) to measure:
   - Current mana-curve distribution (`1`..`7+` mana) per `heroClass`.
   - Rarity distribution (`COMMON`, `RARE`, `EPIC`, `LEGENDARY`) and NWO Common word-count compliance (`<= 24` words).
   - Theme ASFAN density (`>= 0.9..1.5` per 5-card booster / opening draw window) and Enabler-to-Payoff ratio (`>= 1.5:1`).
   - Missing tokens or narrow `< 3`-card Discover pools.

### Stage 2: Fill Skeleton Gaps & Multi-Class Signpost Cycles
1. Plan slot codes before authoring cards (e.g., `CW01` Common 1-drop enabler, `RU03` Rare 3-mana signpost payoff) using `references/asfan-and-skeleton-matrix.md`.
2. Call `upsert_cards` in clean batches (up to 10–15 cards per revision) ensuring every signpost cycle maintains symmetric mana efficiency and rarity across participating classes. Follow `custom-mechanic-and-card` for shared `MISC_CONTENT` keyword tooltips.

### Stage 3: Execute Bulk Balance Sweeps (`patch_project_state`)
Never rewrite entire 20-card JSON objects to tweak numbers across a set. Use `patch_project_state`:
- **`mode: "batch_transform"`** — Filter by `heroClass`, `rarity`, `type`, or card key list and apply uniform deltas or replacements (e.g., `+1 baseHp` on `GUARD` minions, `-1 baseManaCost` on an underperforming spell cycle, or renaming a set tag).
- **`mode: "json_patch"`** — Apply surgical RFC 6902 (`replace`, `add`, `remove`, `copy`, `move`) operations on `/cardsMap/<cardKey>/cardDesc/...`.

### Stage 4: Re-Audit & Fuzz-Smoke the Entire Set in the Sandbox
1. Re-run `inspect_project_and_catalogue` (`mode: "design_audit"`) to confirm zero NWO violations, balanced curve, and target ASFAN.
2. Call `execute_sandbox_check` (`fuzzGames: 8`) so the warm JDK 25 sandbox JIT-compiles every card in the set and plays automated gym smoke matches across the updated card pool (`status: "PASSED"`).
