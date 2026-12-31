# Team 5 Stat Budgets, New World Order (NWO), and Optional Expansion

## 1. Vanilla Minion Stat Budget (`Attack + Health = 2 * Mana + 1`)
| Mana Cost | Baseline Neutral Total | Example Neutral Splits | Class Identity Allowance (`+1` pt) |
| :---: | :---: | :---: | :---: |
| **1** | `3` | `1/2`, `2/1` | `1/3` or `2/2` (vanilla class 1-drop) |
| **2** | `5` | `2/3`, `3/2` | `2/3` + minor keyword (`Guard`, tribe) |
| **3** | `7` | `3/4`, `4/3`, `2/5` | `3/4` + conditional class upside |
| **4** | `9` | `4/5`, `5/4`, `3/6` | `4/5` + minor synergy trigger |
| **5** | `11` | `5/6`, `6/5`, `4/7` | `5/6` + conditional effect |
| **6** | `13` | `6/7` | `6/7` or `5/5` + strong Opener |

### Effect Cost Deductions (Subtract from Baseline Stat Total)
- **Draw 1 card / Discover a card unconditionally**: `-2` to `-3` stat points (e.g., 2-mana `1/2` or `1/1`, 3-mana `2/2`).
- **Deal `N` targeted damage on Opener**: subtract `~1.5 * N` stat points (e.g., 3-mana Deal 2 damage -> `2/2` or `3/1`).
- **Dodge (`DIVINE_SHIELD`)**: `-2` stat points.
- **Dash (`RUSH`)**: `-1` stat point.
- **Charge (`CHARGE`)**: `-3` stat points (avoid high-Attack low-cost Charge bursts).
- **Drain (`LIFESTEAL`)**: `-1` stat point (`-2` on high-Attack minions).

## 2. New World Order (NWO) Complexity Allocation
- **FREE / COMMON (`<= 24` words)**:
  - Single mechanic or clean keyword + 1 simple Opener/Aftermath.
  - Zero simultaneous multi-trigger + aura board-tracking taxes.
- **RARE (`<= 32` words)**:
  - Build-around signpost synergies, conditional bonuses (`EitherOrSpell` / `ConditionalSpell`), targeted board tempo swings.
- **EPIC (`<= 40` words)**:
  - Specialized deckbuilding engines, asymmetric board rules, scaling `ValueProvider` payoffs.
- **LEGENDARY (`1` per deck)**:
  - Named character or iconic artifact crystallizing the class fantasy into a memorable win condition or engine.

## 3. Optional expansion to a set

Use this example only when expanding a class into a larger set. Keep the original decisions and fill gaps revealed by play. Check existing cards before adding a redundant effect.

1. **1-Mana Class Enabler Minion (`COMMON`)** — Early board presence + primary keyword/tribe enabler.
2. **1-Mana Class Utility/Removal Spell (`COMMON`)** — Cheap interaction or cantrip feeding class synergy.
3. **2-Mana Core Minion (`COMMON`)** — Solid 2-drop (`2/3` or `3/2`) advancing the class mechanic.
4. **2-Mana Signature Removal or Tempo Spell (`COMMON`)** — Clean early answer (e.g., 3 damage + conditional bonus).
5. **3-Mana Signpost Build-Around (`RARE`)** — Rewards players for drafting the class theme.
6. **3-Mana Weapon or Value Generator (`COMMON`/`RARE`)** — `DiscoverSpell` (`excludeSource: true`) or `3/2` weapon.
7. **4-Mana Midgame Workhorse Minion (`COMMON`)** — `Guard` / `Dash` stabilizer or token summoner.
8. **4-5 Mana AoE or Swing Spell (`RARE`)** — Board clear or multi-target tempo turn.
9. **5-6 Mana Engine or Scaling Payoff (`EPIC`)** — Converts accumulated class actions into decisive advantage.
10. **6-8 Mana Signature Class Champion (`LEGENDARY`)** — Iconic named finisher with Groovy `TestBase.runGym` verification.
