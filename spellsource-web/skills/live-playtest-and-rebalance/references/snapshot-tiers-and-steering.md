# Steering and replay

Use `manage_game_session` for each call. Replace the example identifiers with values from the current session or `list_snapshots`. A Play button’s tool call ID identifies the reply. A live session ID identifies a running game.

## Inspect and save

```json
{"operation":"inspect_state","sessionId":"SESSION_ID"}
```

Verify the active player, hero IDs, hand, deck counts and legal actions. Save the position before changing cards.

```json
{"operation":"save_snapshot","sessionId":"SESSION_ID","snapshotLabel":"Before balance changes"}
```

## Reopen the position

```json
{"operation":"start_match","mode":"BOT","playLabel":"Replay the original position","fromSnapshotId":"SNAPSHOT_ID","compatibilityMode":"PINNED"}
```

- `PINNED` replays the original card versions.
- `FAST_FORWARD` checks the recorded actions against the new revision. Inspect the returned compatibility tier and behavioral differences.
- `TRANSPLANT` loads saved board state against the new catalogue. Check entity and card references before continuing.

## Make a requested change to a running test

Use one command per `steer_match` call. Player indices are 0 and 1. Inspect the result after each command.

```json
{"operation":"steer_match","sessionId":"SESSION_ID","steerAction":"SET_PLAYER_RESOURCES","steerPayload":{"playerIndex":0,"mana":5,"maxMana":5,"hp":25,"armor":5}}
```

```json
{"operation":"steer_match","sessionId":"SESSION_ID","steerAction":"DRAW_OR_INJECT_CARD","steerPayload":{"playerIndex":0,"cardId":"spell_bang","zone":"HAND"}}
```

For a connected game, `touch_live_game` with `touchOperation: "is_in_match"` checks whether a seat is active. For an authoring test use `inspect_state` to get current legal actions before any requested `play_action`. Never reuse an action index after the state changes.
