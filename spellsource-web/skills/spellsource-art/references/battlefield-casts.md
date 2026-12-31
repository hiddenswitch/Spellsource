# Choreograph the rules on the Unity battlefield

A name alone is enough to start. Look up the exact card in the project and catalogue, read its rules and nested spell classes, then work out a representative turn. For an original spell, use its design brief. Give the designer a cast they can play in chat. Make these decisions yourself unless the designer wants to direct them.

## Read the card as a sequence of events

1. **Follow the rules.** Read nested spells and generated cards. Track ownership, player choices, random recipients, counts and zone changes in order. Give each important consequence a visible beat. Leave damage, death and card movement to the game. Avoid duplicating its targeting marks and combat feedback.
2. **Set up a telling turn.** Choose the right class, Lun, hand and targets. Give a heal a wound, a cleave a survivor beside a lethal target, an enemy quake an untouched ally, a discount a newly affordable card. Stage a second position when a full hand, a kill or another condition changes the outcome.
3. **Draw the action.** Place the gesture, source of force and destination independently. Choose the key poses and timing from the material. Lightning breaks for a dark gap. A gust pushes along its path. A heal lifts. Fit the response to the actor. A one-pixel flinch can be enough for Floating Eye. Keep a body visible until a replacement covers it.
4. **Check the ending.** Compare the same plan on the six reference actors for scale. Check the complete battlefield for occlusion, ownership, arrivals and anything that persists. A single-target filmstrip can miss an entire second delivery. Review a quiet frame after the action as well as the peak.

## Why these casts work

Borrow the reasoning. Give the new card its own silhouette and rhythm. For a set, share a small palette and material across casts so the spells feel related even when their actions differ.

### Web Wrap · the destination pulls

**Read the verb.** The player chooses one enemy unit. A second random enemy also returns to its owner’s hand. A web left on two stationary bodies would read as a persistent restraint. Let the receiving hand supply the pull so the viewer can predict the destination before either body moves.

**Show it.** Stage two eligible enemies and visible room in their hand. Keep the caster’s brief gesture in front of the hero. After targeting clears, trace the receiving hand in white. Launch slightly slack silk from two points on its border to the separate bodies. Let the open weave reveal each silhouette. Close the weave into white bundles, conceal the actors under the closed poses, then tighten the threads and pull the smaller cocoons back. Land a knot at each slot as the cards arrive.

**Check the transition.** In [Web Wrap](web-wrap.py), each main strand grows for four cels, holds for seven and retracts for six. The return flight takes those same six cels. This keeps the bundle on the thread. Use each unit’s resolved `destination`. Switch POV without swapping owners. From the receiving seat, the outline surrounds the foreground hand and both cards arrive face up. From the casting seat, only their backs are visible. With nine cards, the first return fills the hand and the other goes to the graveyard. If a different card actually **roots** a unit, leave the body on the field and sustain an open status overlay until removal.

### Coin Toss · one hit changes into two gifts

**Read the recipients.** One chosen character takes 2 damage. Each player gets a zero-cost Gold Coin that discounts their next card. The target can be friendly. The two beneficiaries stay the same. Keep one damage contact and use both champions as the visual endpoints for the gifts.

**Show it.** Start a hot, spinning coin at the card drop. Draw alternating face and edge poses so its material survives motion. Give it a short ember wake, a sharp stop and one fitted flinch. Let the fire break off at contact. From that very point split two smaller gold coins onto separate soft arcs to `s.hero` and `s.opposing_hero`. Resolve each with a quiet glint. A second flinch would imply more damage.

**Check the transition.** In [Coin Toss](coin-toss.py), the hot flight takes seven cels. Two cels after the hit the gifts begin their twelve-cel flights. Check the exact fork and both arrivals together on the battlefield. For a different spell that grants spendable Lun, [Lunstone](lunstone.py) follows the hero with a spark to the actual meter and lights the rim around the readable value.

### Meteor / Asteroid Impact · the ground predicts the fall

**Read the force.** The caster calls down mass. A hand gesture can announce the cast while the target’s shadow tells the viewer where to look. A horizontal fireball would imply a throw.

**Show it.** Stage a target beside other units so depth and splash size are visible. Grow a dark oval under its feet. Start the bright-edged rock above its crown, barely moving at first. The study gives the shadow a one-cel lead on a six-cel fall. Pack most of the displacement into the last part of the fall. Keep the rock in front of the victim through contact. Compress the body briefly, rebound, then let a low broken ring and angular chips spread from the floor. Scale the contact to the body and leave its neighbors legible.

**Check the consequence.** [Asteroid Impact](asteroid-impact.py) demonstrates the primary slam. The card deals 10 damage to an enemy unit and distributes excess damage randomly among enemies. To show a complete cast, choose a position that explains the branch. A unit with 10 Health takes the entire hit. An unprotected 7-Health unit leaves three points. For that branch, author the resolved follow-ups from the crater to their actual recipients. Repeated hits can land on the same recipient. Keep the first fall unique. Verify actual damage and death in a game.

### Transfer the reasoning

For a new card, ask which earlier decision still applies and which must change. A drain can reuse Coin Toss’s handoff at contact, with a single stream carrying stolen life back to a wounded ally. Let that ally lift and brighten on arrival. A floor rupture can use Meteor’s warning and impact while sending the force **up** through the feet. Drop the falling object entirely.

## Runnable starting points

For an optional starting point, ask `run_workspace_python` for a `vfxStudy` below. The sandbox supplies the editable source. Each scene includes a sample turn, cels, plan, emitters and private checks.

| Study | Use it to explore |
| --- | --- |
| [web-wrap](web-wrap.py) | Receiving-zone origins, multiple returns, overflow and reversed POV |
| [coin-toss](coin-toss.py) | A damaging delivery that splits into gentle player rewards |
| [asteroid-impact](asteroid-impact.py) | A warning on the ground, acceleration from above and a body-sized slam |
| [lunstone](lunstone.py) | Release the crystal to the hero, then chase two lights around the meter. Show the newly affordable card in hand. |
| [earthshake](earthshake.py) | A stamp followed by staggered fractures across the enemy row. Show the separate draw at the hand. |
| [lightning-strike](lightning-strike.py) | A fork from the sky into the crown, a dark gap and a return stroke |
| [grim-vortex](grim-vortex.py) | Both sides drawn into a shared center with staggered pulls |

For homing volleys, feathered buffs, healing notes and split damage see [catalogue casts](catalogue-casts.md).

## Make the real Unity player appear in chat

For a new effect, [create a plan in the sandbox](luau-playbook.md#start-in-the-coding-sandbox). To adapt a study, use the optional example below. Use a fresh folder and keep each render in its own call. When adapting a study for an existing project spell, add `"--card", "spell_actual_id"` on every run. Inspect the private review, fix issues and preserve the SHA of the exact result.

```json
{
  "vfxStudy": "coin-toss",
  "code": "import subprocess,sys\np=write_vfx_study('/workspace/artifacts/vfx/toss-01')\nsubprocess.run([sys.executable,p],check=True)",
  "inspectPng": ["/workspace/artifacts/vfx/toss-01/review/effect-filmstrip.png"]
}
```

For any cast, call **build_spell_vfx** with the reviewed turn (the last JSON line when using a starter), including `previewOnly:true`, `hierarchyPath`, `hierarchySha256`, `effectCategory` and `battlefieldStudy`. This tool call embeds the real recorded Unity battlefield in this conversation. Use one call for each turn the user should see. Skip stand-alone file links and tiny stage previews for board-dependent scenes. A self-contained study can use a real catalogue spell without creating a project card. Never report a save or a match result for a recording.

### Direct the input

Read [the input API and examples](preview-inputs.md). Supply one turn and one intended action. The viewer can play it or let Unity repeat it. For a single choice with several consequences, place the chosen actor first and list secondary recipients in resolution order. For an area cast, randomized hits or a wave that simply selects a whole row, set `requiresTarget:false` even if `targets` lists several units. Call out a deliberate anticipation, feint or POV-specific pause with `inputLuau`. Give each scene its own timing only when it clarifies the action.

### Stage the two views of a transfer

Think about what the caster can see and what the recipient should see. Switch **POV** between **Opponent** and **Friend** on the same Unity player. Keep the effect, target order and owners fixed across the switch. Set `viewAs` inside `battlefieldStudy` to `"opponent"` to open on their side. Player 0 remains the caster. The foreground hand should show faces and the distant hand should show backs. For a receiving-hand study supply `player1.handCardIds` with exactly `handCount` plausible cards. Change both when comparing hand sizes. The list only stages the fictional recipient view. Omit the list for a quick count-only rehearsal.

1. For a return, set `exit:"return"` on each departing unit. The preview follows the pull with a short recorded handoff. A forced discard uses `exit:"discard"`. Never apply a lasting status to a departing unit.
2. Draw from the physical zone. `t.owner_hand` on a receiving unit predicts the new card's layout slot. `t.destination` is its corresponding point on the existing hand perimeter, or the graveyard for a discard. Start a strand there and return the bundle there. Unity traces the receiving hand in white when a strand starts at its edge. Keep thread and cocoon phases in sync and the center clean. Check the silhouette on the way out, the hand after the pull, then replay mid-cast.
3. For a mana grant, redirect a spark from the champion to `s.lun`, the real foreground meter. Light its circular rim and leave the digits open. Keep proximity effects at their own actor's depth. Name ground clips `Shade`, `Shadow` or `Under…`. Do not force all effects over every row. Check an overhead hit against a tall unit between two neighbors. The rock should remain in front of that unit all the way to contact.
4. Inspect a saved turn at full battlefield scale. A flat filmstrip tests timing, pitch and contact ink. Only the battlefield includes sorting groups, card backs, HUD, tombstones and actual slot positions. When the card has alternate results, show a second fitting position with a separate tool call. Iterations of an identical position collapse into the latest preview.

### Design a different position

`battlefieldStudy` is a freely specified turn. Change it directly on the tool call to reuse the identical artifact, or change the Python `position(...)` data and rerun. No menu of fixed layouts. For example, adapt this position to test a heal on the second friendly unit.

```json
{
  "turn": 11,
  "player0": {
    "heroCardId": "hero_loralyn", "hp": 18, "mana": 3, "maxMana": 6,
    "handCardIds": ["minion_reckless_hero"],
    "boardMinions": [{"cardId":"minion_sky_high_surveyor"},{"cardId":"minion_holdout_soldier","hp":2,"maxHp":6}]
  },
  "player1": {
    "heroCardId": "hero_zara", "hp": 24, "mana": 0, "maxMana": 5,
    "handCount": 2, "graveyardCount": 1,
    "boardMinions": [{"cardId":"minion_reckless_hero","attack":3,"hp":3}]
  },
  "targets": [{"player":0,"index":1}]
}
```

- Use real project or catalogue IDs. `player0` casts. The source is inserted automatically. Its other hand cards are `handCardIds`. The opposing hand uses anonymous backs. Each seat may specify `maxHp` and up to seven units. Order the units as they should appear.
- For [deck and graveyard previews](preview-inputs.md#prepare-the-visible-evidence), supply `deckCount` and `graveyardCount` including named cards. Put the owner's unordered `deckCardIds`, the provable subset `knownDeckCardIds` and public `graveyardCardIds` on that same seat. Switch POV without swapping the lists. Leave unspecified slots unknown.
- `targets` lists resolved actors in story order. Index 0 is the first unit of that player, -1 is their hero. Use [] for self. For a row enumerate the affected units. Include each actor once and script repeats. For a return specify `{"player":1,"index":0,"exit":"return"}` on each departing unit. The planner counts free slots in order. Use `exit:"discard"` for a forced discard. One graveyard redirect per take is supported. For an entire discard wave use each actor's `graveyard` directly. Include an existing graveyard pile on late turns so the tombstone is visible.
- Set a launch target for every actual consequence needing a body. Decorative flights do not need an extra target or contact. Record representative random choices explicitly. The preview resets to the same starting position each loop. Recorded exits demonstrate the zone change. For spell and hero power studies, use a match to verify damage, costs and resource totals. [Physical attacks](preview-inputs.md#stage-a-physical-attack) use the game engine directly. Include the cards that its triggers will need.
- In the agent sandbox inspect `splash.json`, `lint.json`, the cels and full filmstrip. Check `contactToActorSizeRatio` (aim for 0.45–1.50), clipped frames, opaque coverage on visible actors and cleanup. Preserve raw composite warnings. A thread spanning the board can have a large whole-cast box and a small local hit. Resolve true pitch errors mathematically and redraw wrong silhouettes. For missed lines exercise the other recipient sizes. For a finished project effect [attach the reviewed hierarchy](luau-playbook.md#validate-render-then-decide) with the unchanged path and SHA. Omit `battlefieldStudy` and `validateOnly` and set `previewOnly:false`.

## Script vocabulary

Keep reusable burst and wake emitters in an inactive parent named `Templates` with active children. Unity clones the named children on cue. Leaving a looping template live can paint a stray spark at board center even when the filmstrip looks clean. Check a full turn and an idle frame.

All names below refer to measured, read-only camera-plane points. Keep the `slot` on offset endpoints and use plain coordinates for cubic handles. Units can supply hand, feet, crown, center and return sockets through Unity's `VfxActorAnchors`. Fallbacks project the actual sprite and respect facing. A fresh local card drag supplies `drop`. A recording without the gesture uses a point between hand and hero.

- `ctx.source` and each member of `ctx.targets` have `center`, `feet`, `crown`, `hand` (casting hand), `owner_hand` (card zone), `opposing_hand`, `hero`, `opposing_hero`, `graveyard`, `lun`, `drop`, `destination`. Older `cast` and `torso` are still valid. Use `s.hero` and `s.opposing_hero` for symmetric rewards even if the hit was friendly.
- In `plan_launch`, `local hit=p:strand("#edeaff",t.destination,t.center,2,4,7,6,12)` draws one pixel of thread. Arguments after the two endpoints are start, grow, hold and retract in 12 Hz ticks, then signed sag in art pixels. The return value is arrival at the body. Call `p:contact(t,hit)`. Start the cocoon's reverse flight at `hit+7` for six ticks to keep it tethered.
- `p:conceal(t,hit+3,15)` temporarily hides a resolved recipient while replacement art is on screen. Hide once per actor. Rewind and disposal restore the view. Give the replacement a closed pose before concealing and keep it until arrival. A clip or a flash at a raw tick can trigger a direct hit without any flight.
- [scene_cast.py](scene_cast.py) implements recipient fitting. [The Luau playbook](luau-playbook.md) covers hooks, cels, script validation and coverage.
