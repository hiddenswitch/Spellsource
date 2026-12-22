---
name: live-playtest-and-rebalance
description: >-
  Launch live Spellsource playtest matches, mutate live server/WebGL game state via authenticated
  token operations (touch_live_game), inspect board state, save and fork 3-tier playtest snapshots
  (PINNED, FAST_FORWARD, TRANSPLANT) across mid-match card rebalancing, and generate PvP invite QR codes.
  Activate whenever the user wants to playtest, set up a board scenario, test a rebalance mid-game,
  inspect the WebGL game, or invite an opponent.
---

# Live Playtest, Board Steering & 3-Tier Snapshot Rebalancing

Follow this workflow to set up exact gameplay board states, verify live Unity WebGL interactions, rebalance cards mid-match without replaying early turns, or share a scannable PvP invite.

## Required Reference Files
- `references/snapshot-tiers-and-steering.md` — `touch_live_game` mutation schemas, 3-tier snapshot fork semantics (`PINNED`, `FAST_FORWARD`, `TRANSPLANT`), and live WebGL session token routing.

## Ordered Tool-Call Sequence

### Start a playable reply

Call `manage_game_session` with `operation: "start_match"` and an explicit mode. For a fresh BOT or HOTSEAT_STEERED match, supply `scenario.seed` and both `scenario.player0` and `scenario.player1`. For each player specify `heroClass`, `hp`, `maxHp`, `mana`, `maxMana`, `handCardIds` and `deckCardIds`. Use the committed class UUID and include the custom hero and power IDs where applicable. Inspect the project and catalogue for real card IDs. Choose a requested random opponent now and include its full list. Split each 30-card deck into opening hand and remaining draw pile. Use empty arrays only for intentionally empty test zones. Give each setup a short distinctive `playLabel` describing what the player will test (for example, “Test Index Spark against Taunt”). To offer alternatives in one reply, call the tool once for each setup. The player starts their chosen match by clicking its label.

A returned `session.id` means the match started. The designer can now act on the battlefield in this reply. Do not take their turn, ask them to launch Unity, or start another match unless they request it. If state is needed later, call `inspect_state` with that session ID.

### Stage 2: Sculpt the Exact Board Scenario (`touch_live_game` / `steer`)
Use `manage_game_session` (`operation: "touch_live_game"` for live Unity WebGL matches, or `action: "steer"` for authoring sessions) to jump straight to the turn and board state being tested without grinding early turns:
- `SET_PLAYER_RESOURCES` — Set exact `mana`, `maxMana`, `hp`, `maxHp`, and `armor` for `PLAYER_0` or `PLAYER_1`.
- `DRAW_OR_INJECT_CARD` — Inject any project draft card or catalogue card directly into `HAND`, `BATTLEFIELD`, `DECK`, or `GRAVEYARD` (draft cards from the active project are registered dynamically into the live match catalogue).
- `REMOVE_OR_DAMAGE_ENTITY` — Deal exact `damage` (testing survival/Enrage/`DamageReceivedTrigger`) or `destroy: true` (testing `Aftermath:` / `MinionDeathTrigger`).
- `ADVANCE_TURN` — End the current turn cleanly so `TurnEndTrigger` / `TurnStartTrigger` and WebGL board updates fire immediately.

### Stage 3: Save a Mid-Match Snapshot Before Rebalancing
1. Call `manage_game_session` (`operation: "inspect"`) to verify current board entities, hand indices, and legal `actionIndex` options.
2. Call `manage_game_session` (`operation: "save_snapshot"`, `label: "Pre-rebalance turn pivot"`) to checkpoint the exact `GameContext` state.

### Stage 4: Rebalance Cards & Fork the Appropriate Snapshot Tier
1. Edit card stats, mana costs, or `SpellDesc` effects with `patch_project_state` (`mode: "json_patch"` or `"in_slot_replace"`), then verify compilation via `validate_and_test_cards`.
2. Call `manage_game_session` (`operation: "fork_snapshot"`, `snapshotId`, `tier`) choosing the right tier from `references/snapshot-tiers-and-steering.md`:
   - **`PINNED`**: Replays against the original frozen revision (`baseRevisionId`) to reproduce a baseline bug.
   - **`FAST_FORWARD`**: Re-hydrates existing in-play/in-hand cards against the new `headRevisionId` stats and rules text immediately at the saved turn!
   - **`TRANSPLANT`**: Swaps old card keys for newly renamed/split replacement card keys (`cardReplacements`) inside the saved board/hand/deck state.

### Stage 5: PvP Playtest Invite QR (Optional)
1. Call `manage_collection_decks_and_invites` (`operation: "publish_project_cards"` -> `"create_or_update_deck"` -> `"create_match_invite_qr"`) to return a scannable PNG QR code and room URL for a human opponent on mobile or desktop.

Use `search_workshop_artifacts` with kind Match or Snapshot to locate an earlier playtest. Pin the returned messageId, toolCallId and artifactId with `read_workshop_artifact(materialize:true)`. Open the returned /workspace/artifacts path for the engine replay (including its content version and RNG seed) and available server spans. An older replay can have no collected spans.
