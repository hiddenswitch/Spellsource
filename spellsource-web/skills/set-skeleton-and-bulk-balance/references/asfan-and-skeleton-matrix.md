# Set Skeleton Matrix, ASFAN Math & Batch Transform Recipes

## 1. Optional ten-card example for one class

Use only the slots the brief calls for. The codes identify slots within a class, so `C-M3` is the third Common minion slot. Its cost comes from the mana column.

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
| `L-M1` | `LEGENDARY` | `MINION` / `HERO` | `6–8` | Archetype capstone with a short name |

## 2. Expected theme frequency (ASFAN)

Each `p` is the share of collectible cards at that rarity matching the theme. The project audit models a five-card sample with `3.5` Commons (including Free), `1.1` Rares, `0.3` Epics and `0.1` Legendaries when all four pools are present.

$$\text{ASFAN}(M) = 3.5 \cdot p_{\text{Common}}(M) + 1.1 \cdot p_{\text{Rare}}(M) + 0.3 \cdot p_{\text{Epic}}(M) + 0.1 \cdot p_{\text{Legendary}}(M)$$

The audit redistributes missing rarity weights and uses `5 × matches / total` for a single rarity. For example, two matching cards among five Rares in a Rares-only package give an ASFAN of 2. This estimate does not predict a specific deck’s opening hand.

For a major set mechanic, `0.9–1.5` per five cards and `1.5–2` enablers per payoff can be starting points. Actual play and the designer’s goals determine the right density. Check the role of each card by reading it.

## 3. Surgical Bulk Balance via `patch_project_state`
```json
{
  "summary": "Tune Chrono Adept and Time Slip",
  "patches": [
    {
      "op": "replace",
      "path": "/cards_map/minion_chrono_adept/cardDesc/baseHp",
      "value": 3
    },
    {
      "op": "replace",
      "path": "/cards_map/spell_time_slip/cardDesc/baseManaCost",
      "value": 2
    }
  ]
}
```
