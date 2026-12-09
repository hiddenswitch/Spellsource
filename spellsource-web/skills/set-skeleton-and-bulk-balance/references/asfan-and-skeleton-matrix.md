# Set Skeleton Matrix, ASFAN Math & Batch Transform Recipes

## 1. Mini-Set / Package Slot Matrix (Per Class, 10-Card Module)
| Slot Code | Rarity | Card Type | Target Mana | Structural Role |
| :--- | :--- | :--- | :---: | :--- |
| `C-M1` | `COMMON` | `MINION` | `1` | Early curve + primary mechanic Enabler |
| `C-S1` | `COMMON` | `SPELL` | `1–2` | Cheap interaction / token or keyword Enabler |
| `C-M2` | `COMMON` | `MINION` | `2` | Bread-and-butter tempo 2-drop (`<= 24` words) |
| `C-M3` | `COMMON` | `MINION` | `3–4` | Midgame `Guard` / `Dash` board stabilizer |
| `C-S2` | `COMMON` | `SPELL` | `3–4` | Core removal or card-draw tool |
| `R-M1` | `RARE` | `MINION` | `3` | Archetype Signpost Payoff #1 |
| `R-S1` | `RARE` | `SPELL` | `4–5` | Swing / AoE / `DiscoverSpell` (`excludeSource: true`) |
| `R-W1` | `RARE` | `WEAPON` / `MINION` | `2–4` | Class weapon or secondary synergy engine |
| `E-X1` | `EPIC` | `MINION` / `SPELL` | `5–6` | Scaling `ValueProvider` or build-around rule-bender |
| `L-M1` | `LEGENDARY` | `MINION` / `HERO` | `6–8` | Iconic named archetype capstone |

## 2. ASFAN Density Formula (5-Card Booster / Opening Hand Window)
In a standard 5-card pack (`3.5` Commons, `1.1` Rares, `0.3` Epics, `0.1` Legendaries):
$$\text{ASFAN}(M) = 3.5 \cdot p_{\text{Common}}(M) + 1.1 \cdot p_{\text{Rare}}(M) + 0.3 \cdot p_{\text{Epic}}(M) + 0.1 \cdot p_{\text{Legendary}}(M)$$
- **Primary Set Mechanic Target**: `ASFAN >= 0.9 .. 1.5` (requires `>= 25%` of Commons carrying or enabling the mechanic!).
- **Enabler-to-Payoff Ratio**: Maintain `1.5x` to `2.0x` as many Enablers as Payoffs so players rarely draw dead Payoffs.

## 3. Surgical Bulk Balance via `patch_project_state`
```json
{
  "mode": "json_patch",
  "patches": [
    {
      "op": "replace",
      "path": "/cardsMap/minion_chrono_adept/cardDesc/baseHp",
      "value": 3
    },
    {
      "op": "replace",
      "path": "/cardsMap/spell_time_slip/cardDesc/baseManaCost",
      "value": 2
    }
  ]
}
```
