# Direct a playable turn

Decide what the player does before animating the result. Read the card, including secondary effects and target selection. Choose the board and write the input yourself. Show the finished turn with one `build_spell_vfx` call per study in the conversation. Leave Auto-play on. The user can uncheck it to restore the starting board, take the action manually and try again. **POV** changes the viewer. Player 0 always acts, even from the far side.

For a requested **custom** minion move, see [actor events](actor-events.md). Bind the named event to the affected minion. The input script still controls only the player's choices. In a custom attack preview, `cardKey` can be the reacting minion while `attackerIndex` always identifies the attacker. A plain demonstration needs no effect files.

## Choose the player action

- Use `previewOnly:true` with a [battlefieldStudy](battlefield-casts.md#design-a-different-position). Both seats, the selected source, recipient order and hand composition belong to that study. Supply `player1.handCardIds` if the receiving hand matters. Choose an affordable play, a plausible turn and a visible consequence.
- `action:"spell"` is the default. Set `cardKey` to the spell. Unity inserts it ahead of the other friendly hand cards. For `action:"hero_power"`, use the matching power ID and its actual hero. Use the checked `hierarchyPath` and `hierarchySha256` for these two actions.
- For `action:"attack"`, put the attacker in `player0.boardMinions` and set its zero-based `attackerIndex`. For a standard attack set `cardKey` to that unit. Choose one enemy unit or hero and omit the art fields. The server uses the project’s current card rules to resolve one legal attack in an isolated game. Unity plays its actual combat events in response to the gesture.
- `requiresTarget:true` means the player chooses exactly the first actor in `targets`. Include all affected actors in order. A web that chooses one unit and then pulls a random neighbor has one selection and two recipients. `requiresTarget:false` means a single activation. A quake might still hit three units. A mana grant to self can use `targets:[]`. Use `index:-1` for a hero. Each affected actor appears once. Schedule multiple hits on a recipient in the motion plan.
- Spell and hero power studies illustrate the specified recipients and exits. Use a playtest to verify their costs, legal choices and rules. Previewing any action leaves the user’s match and cards unchanged.

## Separate aiming from the effect

During target selection Unity draws the dashed line and action icon. A physical attack connects both actors at the chest and marks the defender with red crossed swords. A spell uses a blue comet and a hero power uses a gold sun. Give the eye time to follow the line. For a first demonstration hold the target for about 300–350 ms before the last submit. Check both seats at game size. The line should sit above the actors, then clear as soon as the action starts. Cancel and reselect once when testing custom input.

Draw only the spell’s physical consequence in the motion plan. For example, the aim line ends before the first strand of silk appears. Web Wrap can then pull several targets from the hand border. A storm can fall from the sky. An untargeted row effect skips aiming entirely. Use the first explicit choice for targeting even if later effects hit other units. Unity maps its wider action vocabulary to the same icons in history. The study API currently accepts only `attack`, `spell` and `hero_power`.

## Stage a physical attack

Read both units. Use printed stats by default. An Opener belongs to playing the unit from hand. A unit already on the board should be able to attack now. Pick a legal defender, honoring Guards and attack restrictions. When a trigger needs another unit, a card in hand, a draw or a graveyard, include those actual card IDs. A count by itself supplies display slots, which cannot draw a particular card or activate a card rule.

For example, put Darkshard Duelist (7/7) opposite Forest Magistrate (6/3). Neither Opener fires just because the units are in the opening position. Check the attack pose, the hit particles where the two silhouettes meet, the 7 and 6 damage indicators, the Magistrate leaving the board and the Duelist holding at 1 health. Check that the next loop restores both units. Switch POV to inspect the same event sequence. To study a shield, Aftermath or extra summon, change the board and let the engine determine the result.

Keep `inputLuau` responsible for selecting and aiming. Leave attack damage, triggers, impact particles, smoke and death effects to the game. Adding a second scripted hit double-counts contact. If the move is illegal, stage a legal equivalent and disclose the change. For a player choosing among many turns, use a playable match.

## Prepare the visible evidence

Use a position that explains the action. A bounce needs room in the receiving hand, a burn from overflow needs a full hand and a legible graveyard, and a deck effect needs cards to inspect. Each player accepts `deckCount`, `deckCardIds` (the owner's unordered contents, repeat IDs for copies), `knownDeckCardIds` (only copies the other side can prove are still present), `graveyardCount` and `graveyardCardIds` (public, oldest first). Counts include the named cards. Other slots are unknown. Supplying a hidden card in that seat's inventory does not reveal it to the other seat.

For example, give the defender two copies of a unit, one just shuffled in publicly. Update the position before sending it to `build_spell_vfx`. Keep the same lists when switching POV.

```python
soldier = "minion_holdout_soldier"
study["player1"].update(deckCount=18, deckCardIds=[soldier, soldier],
                        knownDeckCardIds=[soldier])
```

With Auto-play off, click the defender's deck. From Opponent, its owner sees two copies and ×16 unknown. From Friend, the attacker sees one copy and ×17 unknown. After an unseen draw, even the publicly shuffled copy could be gone. Keep only the minimum count that must remain. Never claim a draw order. Use these fields only for synthetic demonstrations.

Check the near and far hands on first load and again after reset. Check the leading edge of a cast against the hero, the landing against the recipient, and returned cards over the graveyard. Keep rear ground shadows separate from foreground cels and particles. Size contact to the recipient's visible silhouette.

Deliver each demonstration through the Unity widget. It offers Auto-play, manual control, POV and Record. Recording advances at 60 simulation frames per second, even on a slower device. The user can download the animated WebP or select a frame for a PNG. A preview recording is a review aid. Saving the reviewed hierarchy to a card is a separate operation.

## Write the gesture in Luau

Set `battlefieldStudy.inputLuau` to source text returning a function. In a Python scene starter pass `aim=False` for a direct cast and `inputs=script` to `position(...)`, or edit the study object after generation. A plain action can omit the script. This example lets the far-side viewer find the source before it acts.

```lua
return function(ctx)
    local hold = if ctx.pov == "opponent" then 440 else 180
    local keys = {"source", hold, "submit"}
    if ctx.targeted then
        table.insert(keys, "target")
        table.insert(keys, if ctx.action == "attack" then 350 else 300)
        table.insert(keys, "submit")
    end
    return keys
end
```

The API compiles and runs this short program for both seats. Read-only `ctx` contains `pov` ("friend" or "opponent"), `action`, `targeted` (boolean) and `recipients` (number of resolved targets). Return a dense list of at most 24 entries.

| Entry | Unity EventSystem behavior |
| --- | --- |
| `"source"` | Focus the recorded hand card, power or attacker |
| `"target"` | Focus the chosen recipient after submitting the aimed source |
| `"submit"` | Activate the focused object. The last submit starts the animation |
| `"cancel"` | Back out of aiming. Focus the source again to retry |
| integer | Wait 1–3000 milliseconds, up to 5000 total |

End on the final submit. Example feint for an aimed action only: `{"source",180,"submit","target",160,"cancel",120,"source",120,"submit","target",90,"submit"}`. The player owns the loop, the end-of-animation hold and the snapshot reset. Never poll, sleep, send coordinates, access another UI element or loop a script. Invalid sequences fail before presentation. Inspect `battlefieldStudy.inputs.friend`, `.opponent` and `.coverage` in the result.

## Example tool call

```json
{
  "cardKey": "minion_holdout_soldier",
  "previewOnly": true,
  "battlefieldStudy": {
    "action": "attack",
    "attackerIndex": 0,
    "requiresTarget": true,
    "turn": 15,
    "player0": {
      "heroCardId": "hero_zara", "hp": 23, "mana": 8, "maxMana": 8,
      "handCardIds": ["minion_sky_high_surveyor"],
      "boardMinions": [{"cardId": "minion_holdout_soldier", "hp": 4}]
    },
    "player1": {
      "heroCardId": "hero_ascella_aeon", "hp": 21, "mana": 7, "maxMana": 8,
      "handCount": 1, "handCardIds": ["minion_reckless_hero"],
      "boardMinions": [{"cardId": "minion_darkshard_duelist", "hp": 5}]
    },
    "targets": [{"player": 1, "index": 0}],
    "inputLuau": "return function(ctx) return {'source', if ctx.pov == 'friend' then 200 else 440, 'submit', 'target', 240, 'submit'} end"
  }
}
```

## Keep the timing understandable

Use input pauses to make a choice legible. Give the projectile, recoil and follow-through to the saved `luauScript` motion plan. Choreograph moving destinations with Unity anchors so both views work. Draw changing silhouettes in cels at 12 FPS and tween motion at 60 FPS. Inspect the same moment from both sides, then stop Auto-play mid-action. Check that the starting hand and actors return, one manual action triggers one take, and the next take starts cleanly.
