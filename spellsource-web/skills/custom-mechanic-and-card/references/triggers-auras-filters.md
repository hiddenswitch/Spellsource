# Triggers, Auras, Filters, and ValueProviders

## 1. Self-Scoped vs Board-Scoped Triggers (`hostTargetType`)
- **Self-Targeted Event (`"Whenever this minion takes damage..."`)**:
```json
{
  "trigger": {
    "eventTrigger": {
      "class": "DamageReceivedTrigger",
      "hostTargetType": "IGNORE_OTHER_TARGETS"
    },
    "spell": {
      "class": "BuffSpell",
      "target": "SELF",
      "attackBonus": 2
    }
  }
}
```
- **Self-Sourced Event (`"After this minion attacks..."`)**:
```json
{
  "trigger": {
    "eventTrigger": {
      "class": "AfterPhysicalAttackTrigger",
      "hostTargetType": "IGNORE_OTHER_SOURCES"
    },
    "spell": {
      "class": "DrawCardSpell",
      "value": 1
    }
  }
}
```
- **Friendly Player Event (`"After you cast a spell..."`)**:
```json
{
  "trigger": {
    "eventTrigger": {
      "class": "AfterSpellCastedTrigger",
      "sourcePlayer": "SELF"
    },
    "spell": {
      "class": "MissilesSpell",
      "target": "ENEMY_CHARACTERS",
      "value": 1,
      "howMany": 2
    }
  }
}
```

## 2. Dynamic Scaling (`EntityCountValueProvider` + `AlgebraicValueProvider`)
```json
{
  "class": "DamageSpell",
  "value": {
    "class": "AlgebraicValueProvider",
    "operation": "ADD",
    "value1": 1,
    "value2": {
      "class": "EntityCountValueProvider",
      "target": "FRIENDLY_MINIONS",
      "filter": {
        "class": "RaceFilter",
        "race": "MECH"
      }
    }
  }
}
```

## 3. Continuous Board & Hand Auras (`BuffAura` & `CardCostModifierAura`)
- Use `AURA_RUSH`, `AURA_TAUNT`, `AURA_LIFESTEAL` inside `AttributeAura` (never raw `RUSH` / `TAUNT` on an aura, so removing the aura bearer cleanly removes the granted keyword).
