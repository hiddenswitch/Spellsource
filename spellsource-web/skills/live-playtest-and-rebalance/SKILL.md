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

For a screenshot or sample position, stage the requested board and hand directly in the opening scenario. Use real cards with their assigned art and effects. Leave the turn ready for the designer.

## Choose how to start

Use `manage_game_session`. In Workshop chat the result contains a Play button pinned to the current revision. Wait for the designer to press it. A direct MCP call can return a live session immediately.

| Goal | Request |
| --- | --- |
| Play the draft against an AI | `start_match`, mode `BOT`, complete scenario |
| Control both sides of a test | `start_match`, mode `HOTSEAT_STEERED`, complete scenario |
| Use an existing saved deck | `start_constructed_bot_match` with `deckId` and the chosen `botDeckId` from saved content |
| Run the project’s saved boss encounter | `start_match` with `mode: "ROGUE_ENCOUNTER"`. Verify the project encounter first. Omit scenario. |
| Reopen a saved position | `start_match` with mode, `fromSnapshotId` and `compatibilityMode`. Omit scenario. |

## Assemble a complete match

1. Read [the full game example](references/full-game.json) with `skill_read`. It contains two complete 30-card premades, Quick Draw Outlaw and Tempo Witch. Copy the structure and replace the sides the designer wants to change.
2. Use `inspect_project_and_catalogue` with `mode: "project_overview"` for draft keys and `mode: "search_catalogue"` for built-ins. For saved lists use `manage_collection_decks_and_invites` with `operation: "list_saved_content"`. Choose a random opponent before creating the button. If no premade is available, say so and build a legal opponent from verified cards. Name the actual opponent in `playLabel`.
3. Set `scenario.player0` to the designer and `scenario.player1` to the opponent. For each custom class copy the committed CLASS card’s `heroClass` UUID, its `hero` into `heroCardId`, and the linked HERO card’s `heroPower` into `heroPowerCardId`. Use the same revision for all three. Built-in classes retain catalogue IDs such as COPPER. A palette sets appearance only.
4. Build each list from collectible class and neutral spells, minions and weapons. Use one ID per copy. Keep heroes, powers, CLASS cards, MISC_CONTENT cards and generated tokens out of the deck. For a regular game shuffle each list once, place four cards in `handCardIds` and put the remaining 26 in `deckCardIds`. Check the combined counts. A requested opening card uses one of those four slots. Empty arrays intentionally create empty zones.
5. The scenario starts on player 0’s turn with the specified hands already dealt. Set both players to 30 hp and maxHp, 0 armor, and player 0 to 1 mana and maxMana. Set player 1 to 0 mana and maxMana before their first turn. Supply an integer `scenario.seed` for engine randomness. To reproduce a test keep the same seed, revision, hands and deck order.
6. Send the full payload in one call. If validation reports a missing field, correct the indicated player and resubmit. If an ID is unknown, check the saved project revision or catalogue. Announce the matchup only after the tool returns its Play button. Use a separate button for each alternative.

## Set up a focused test

Short lists are useful for testing a specific interaction. This position gives player 0 enough mana for Bang! and one card to draw. Moon Fox starts on the opponent’s board. Use `boardMinions` with objects containing `cardId` and optional `attack` or `hp` for damaged or buffed minions. Otherwise use `boardCardIds`. Specify only one board representation per player.

```json
{
  "operation": "start_match",
  "mode": "HOTSEAT_STEERED",
  "playLabel": "Test Bang! against Moon Fox",
  "scenario": {
    "seed": 42,
    "player0": {
      "heroClass": "COPPER", "hp": 30, "maxHp": 30, "mana": 2, "maxMana": 2,
      "handCardIds": ["spell_bang"], "deckCardIds": ["minion_doodles"]
    },
    "player1": {
      "heroClass": "PEACH", "hp": 30, "maxHp": 30, "mana": 1, "maxMana": 1,
      "handCardIds": [], "deckCardIds": ["spell_fire_ring"], "boardCardIds": ["minion_moon_fox"]
    }
  }
}
```

## Inspect or replay

After play begins, use `inspect_state` with the live session ID to verify heroes, resources, hand and deck sizes, active player and legal actions. Leave the designer’s turn to them unless they ask you to play. For steering, saving and replaying, read [snapshot tiers and steering](references/snapshot-tiers-and-steering.md).

Use `search_workshop_artifacts` with kind Match or Snapshot to find prior playtests. Pass the returned messageId, toolCallId and artifactId to `read_workshop_artifact` with `materialize: true` to inspect the replay, content version, seed and available server spans.

## Live opponent decks in Workshop

Use `manage_game_session` with `operation: "start_match"` and a complete scenario. For an ordinary playtest omit `opponentDecks`. Return a single Play button. Only when the designer asks to invite another player, set `opponentDecks` beside `scenario` and choose the policy in the tool. Workshop shows the guest URL beside Play. Never print a ticket or ask the host to configure the invitation. The link grants one opposing seat. Anyone using the link can join without creating an account.

- To share the current board with its existing opponent, set `{"mode":"assigned"}`. Use this for saved positions.
- To let the opponent choose any playable deck in their Collection, set `{"mode":"collection"}`. Signed-out guests choose from starter decks.
- To assign a specific saved deck, set `{"mode":"assigned","deck":{"deckId":"saved-id"}}`.
- To offer a shortlist, set `{"mode":"choice","decks":[{"deckId":"first-id"},{"deckId":"second-id"}]}`. Offer 2 to 24 distinct decks. Replace the example IDs with IDs from the host’s Collection.
- An explicit draft can replace any deck object above. Supply `name`, `heroClass`, `handCardIds`, and `deckCardIds`. Supply `heroCardId` and `heroPowerCardId` for a custom class. Draft lists may use unpublished cards in this revision. Keep opening cards out of the draw pile.

Tell the host to press Play and leave the chat open. The guest can join before or after the host presses Play. Once both are ready, one match starts with the scenario’s board and resources. Saved decks are shuffled and dealt four cards. Explicit lists use their specified opening hands and draw piles.

### Explicit alternate formats

Ordinary Play uses the project and Spellsource. Only if the designer asks to play with another library, call `inspect_project_and_catalogue` with a lowercase `catalogueKey`, exact `formatName` and a card name or ID as `query`. For example, use `{"catalogueKey":"hearthstone","formatName":"Standard","query":"Mogu Warmaster"}` for that requested library. Wild uses `"Wild"`. Verify both hands and decks against the selected format. Pass the same key and format inside `scenario` on `manage_game_session` with two complete player specifications and a seed. Use assigned seats for an invite. Omit the pair when resuming a snapshot. If the library is unavailable, report that and ask before substituting a different format.
