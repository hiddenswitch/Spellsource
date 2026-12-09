# Live Game Token Mutations (`touch_live_game`) & 3-Tier Snapshot Semantics

## 1. Live Unity WebGL Server-Token Mutations (`action: "touch_live_game"`)
Every live Unity WebGL client receives a `GameState` stream over gRPC (`SpellsourceClient`). Calling `manage_game_session` with `action: "touch_live_game"` mutates the authoritative `GameContext` on `spellsource-server` (`AuthoringMatchManager`) and pushes an updated `OnGameState` frame directly to the live WebGL canvas (`window.__spellsourceInspectUnityGameState()`).

```json
{
  "action": "touch_live_game",
  "liveMutations": [
    {
      "kind": "SET_PLAYER_RESOURCES",
      "playerIndex": 0,
      "mana": 10,
      "maxMana": 10,
      "hp": 25,
      "armor": 5
    },
    {
      "kind": "DRAW_OR_INJECT_CARD",
      "playerIndex": 0,
      "cardId": "minion_cinderplate_sentinel",
      "zone": "BATTLEFIELD",
      "count": 1
    },
    {
      "kind": "DRAW_OR_INJECT_CARD",
      "playerIndex": 0,
      "cardId": "spell_molten_decree",
      "zone": "HAND",
      "count": 1
    },
    {
      "kind": "REMOVE_OR_DAMAGE_ENTITY",
      "entityId": 14,
      "damage": 2
    }
  ]
}
```

## 2. Snapshot Fork Tiers (`action: "fork_snapshot"`)
| Tier | Card Definitions Used | Best For |
| :--- | :--- | :--- |
| **`PINNED`** | Frozen `snapshot.baseRevisionId` | Deterministically reproducing an observed trigger bug before touching card JSON. |
| **`FAST_FORWARD`** | Latest project `headRevisionId` | Testing a mana cost, Attack/HP, or `SpellDesc` rebalance from Turn 6 without replaying Turns 1–5. |
| **`TRANSPLANT`** | Latest `headRevisionId` + `cardReplacements` map | Replacing a cut card in hand/board/deck with a newly authored replacement card mid-scenario. |
