---
name: live-playtest-and-rebalance
description: Stage a board and hand, launch or inspect a Unity match, test a revision against a snapshot, steer play or invite a guest.
---

# Playable positions and live tests

## Stage what the designer needs to see

For planning scenery, use the packed Unity views and hit boxes in `spellsource-art/references/battlefield-layout.md`. For a playable scenario, read the premade decks directly from `/opt/spellsource-examples/live-playtest-and-rebalance/references/full-game.json` with workspace Python.

- **A scene or screenshot.** Build a real position with the requested sides, units and hand. Reuse existing cards. For missing pieces save the playable draft with `new-hero-class` or `custom-mechanic-and-card`, then finish unpublished project cards with `spellsource-art`. Verify the saved revision before preparing Play. A one-turn scene can use short decks.
- **A custom arena.** When the venue or placement itself is requested, use `spellsource-art/references/battlefield-layout.md` to build the surface and guides. Supply `battlefield` beside `scenario` on `start_match`. A normal matchup uses the existing board.
- **An interaction.** Give the player enough Lun, legal targets and a reason to choose between plays. A frost spell in hand makes sense beside an enemy about to attack and a friendly unit that benefits from Frozen enemies. For a demonstration of just one cast or attack, use the recorded Unity action in `spellsource-art`. To test the rules or let the designer keep playing, use a match.
- **A revision.** For “start with a wounded guard”, change the scenario. For “make the guard survive this attack in future games”, check the existing stats and rule, edit the intended card, then replay the same position. Steering a running match leaves the saved card unchanged.

## Choose how to start

Use `manage_game_session`. Workshop prepares a Play button pinned to the revision. The designer starts the game. A direct MCP call can return a live session immediately.

| Goal | Request |
| --- | --- |
| Play the draft against an AI | `start_match`, mode `BOT`, complete scenario |
| Control both sides of a test | `start_match`, mode `HOTSEAT_STEERED`, complete scenario |
| Use an existing saved deck | `start_constructed_bot_match` with `deckId` and the chosen `botDeckId` from saved content |
| Run the project’s saved boss encounter | `start_match` with `mode: "ROGUE_ENCOUNTER"`. Verify the project encounter first. Omit scenario. |
| Reopen a saved position | `start_match` with mode, `fromSnapshotId` and `compatibilityMode`. Omit scenario. |

## Prepare the two sides

1. For a regular game start from [two complete premades](references/full-game.json), Quick Draw Outlaw and Tempo Witch. For a scene start from the focused test below.
2. Use `inspect_project_and_catalogue` for draft keys. Set `includeCatalogue: true` and a focused `query` for built-ins. For saved lists use `manage_collection_decks_and_invites` with `operation: "list_saved_content"`. Choose a random opponent before creating the button. If no premade is available, say so and build a legal opponent from verified cards. Name the actual opponent in `playLabel`.
3. Set `scenario.player0` to the designer and `scenario.player1` to the opponent. For each custom class copy the committed CLASS card’s `heroClass` UUID, its `hero` into `heroCardId`, and the linked HERO card’s `heroPower` into `heroPowerCardId`. Use the same revision for all three. Built-in classes retain catalogue IDs such as COPPER. A palette sets appearance only.
4. Build each list from collectible class and neutral spells, minions and weapons. Use one ID per copy. Keep heroes, powers, CLASS cards, MISC_CONTENT cards and generated tokens out of the deck. For a regular game shuffle each list once, place four cards in `handCardIds` and put the remaining 26 in `deckCardIds`. Check the combined counts. A requested opening card uses one of those four slots. Empty arrays intentionally create empty zones.
5. The scenario starts on player 0’s turn with the specified hands already dealt. For a regular opening set both players to 30 hp and maxHp, 0 armor, and player 0 to 1 mana and maxMana. Set player 1 to 0 mana and maxMana before their first turn. Supply an integer `scenario.seed` for engine randomness. To reproduce a test keep the same seed, revision, hands and deck order.
6. Send one complete setup per Play button. Correct any invalid fields or missing IDs and verify the tool result before announcing the matchup.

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

Omit `opponentDecks` unless asked to invite a player. For an invitation include it alongside `scenario` or `fromSnapshotId`. Workshop shows the guest URL beside Play. Never print a ticket or ask the host to configure the invitation. The link grants one opposing seat. Anyone using the link can join without creating an account.

- To share the current board with its existing opponent, set `{"mode":"assigned"}`. Use this for saved positions.
- To let the opponent choose any playable deck in their Collection, set `{"mode":"collection"}`. Signed-out guests choose from starter decks.
- To assign a specific saved deck, set `{"mode":"assigned","deck":{"deckId":"saved-id"}}`.
- To offer a shortlist, set `{"mode":"choice","decks":[{"deckId":"first-id"},{"deckId":"second-id"}]}`. Offer 2 to 24 distinct decks. Replace the example IDs with IDs from the host’s Collection.
- An explicit draft can replace any deck object above. Supply `name`, `heroClass`, `handCardIds`, and `deckCardIds`. Supply `heroCardId` and `heroPowerCardId` for a custom class. Draft lists may use unpublished cards in this revision. Keep opening cards out of the draw pile.

Tell the host to press Play and leave the chat open. The guest can join before or after the host presses Play. Once both are ready, one match starts with the scenario’s board and resources. Saved decks are shuffled and dealt four cards. Explicit lists use their specified opening hands and draw piles.

## Alternate formats

Ordinary Play uses the project and Spellsource. Only if the designer asks to play with another library, call `inspect_project_and_catalogue` with a lowercase `catalogueKey`, exact `formatName` and a card name or ID as `query`. For example, use `{"catalogueKey":"hearthstone","formatName":"Standard","query":"Mogu Warmaster"}` for that requested library. Wild uses `"Wild"`. Verify both hands and decks against the selected format. Pass the same key and format inside `scenario` on `manage_game_session` with two complete player specifications and a seed. Use assigned seats for an invite. Omit the pair when resuming a snapshot. If the library is unavailable, report that and ask before substituting a different format.
