# Canonical `SpellDesc` Composition Cookbook

## 1. Wrapped `battlecry` (`Opener:`) and unwrapped `deathrattle` (`Aftermath:`)

The `runGym` example uses `minion_cinderplate_sentinel` as the card key for this descriptor.

```json
{
  "name": "Cinderplate Sentinel",
  "baseManaCost": 4,
  "type": "MINION",
  "heroClass": "RUST",
  "baseAttack": 3,
  "baseHp": 5,
  "rarity": "RARE",
  "description": "Guard. Opener: Deal 2 damage to an enemy minion. Aftermath: Gain 4 Armor.",
  "battlecry": {
    "targetSelection": "ENEMY_MINIONS",
    "spell": {
      "class": "DamageSpell",
      "value": 2
    }
  },
  "deathrattle": {
    "class": "BuffSpell",
    "target": "FRIENDLY_HERO",
    "armorBonus": 4
  },
  "attributes": {
    "TAUNT": true,
    "BATTLECRY": true,
    "DEATHRATTLES": true
  },
  "collectible": true,
  "set": "CUSTOM",
  "fileFormatVersion": 1
}
```

## 2. Sequential Multi-Effect (`MetaSpell`) + Conditional Branching (`EitherOrSpell`)
```json
{
  "class": "MetaSpell",
  "spells": [
    {
      "class": "DrawCardSpell",
      "value": 1
    },
    {
      "class": "EitherOrSpell",
      "condition": {
        "class": "ManaMaxedCondition"
      },
      "spell1": {
        "class": "BuffSpell",
        "target": "FRIENDLY_HERO",
        "armorBonus": 6
      },
      "spell2": {
        "class": "BuffSpell",
        "target": "FRIENDLY_HERO",
        "armorBonus": 3
      }
    }
  ]
}
```

## 3. Safe Non-Recursive `DiscoverSpell`
```json
{
  "class": "DiscoverSpell",
  "spell": {
    "class": "ReceiveCardSpell"
  },
  "cardFilter": {
    "class": "CardFilter",
    "cardType": "SPELL",
    "heroClass": "BLUE"
  },
  "excludeSource": true
}
```
