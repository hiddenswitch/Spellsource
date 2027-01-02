# Triggers, auras and dynamic values

Copy the matching JSON fragment from `/opt/spellsource-examples/custom-mechanic-and-card/references/`. Test with a second copy in play to catch accidental cross-triggers.

| Situation | Condition | File |
| --- | --- | --- |
| This minion receives damage | `IGNORE_OTHER_TARGETS` | [damage-received.json](damage-received.json) |
| This minion attacks | `IGNORE_OTHER_SOURCES` | [after-attacking.json](after-attacking.json) |
| You cast a spell | `sourcePlayer` set to `SELF` | [after-spell.json](after-spell.json) |
| Damage grows with friendly Mechs | Count with a race filter and add one | [count-mechs.json](count-mechs.json) |

Use `AURA_RUSH`, `AURA_TAUNT` or `AURA_LIFESTEAL` inside `AttributeAura` so removing the bearer also removes the keyword it granted.
