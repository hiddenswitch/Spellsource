# Choreograph the rules on a playable-looking board

A name alone is enough to start. Look up the exact card in the project and catalogue, read its rules and nested spell classes, then work out a representative turn. For an original spell, use its design brief. Give the designer a cast they can play in chat. Make these decisions yourself unless the designer wants to direct them.

## Read the card as a sequence of events

1. Identify what is spent, who acts, which objects change, who receives the consequences, and what remains when the dust clears. Follow nested spells, counts, ownership, actual zone transitions and the ordering of "then", "if", "random" and "excess". Distinguish the selected unit from secondary recipients. Read any generated card too. A name like Web can suggest a persistent status even when the rules return two units.
2. Set the stage before drawing. Choose a caster of the right class, enough Lun, the source card, a credible hand, health and a small readable board. Put a wounded ally under a heal, a survivor beside a lethal target for cleave, two eligible units under a two-unit return, an enemy row and one untouched ally under an enemy-only quake. For excess damage pick a recipient with less HP than the hit. For a discount, put the newly affordable card in hand. Use a second recorded position when a full hand, a kill or another condition changes the story. Keep the canonical six-actor line for private size checks.
3. Place the cause, the moving material, and its destination independently. A cast gesture can come from the champion's hand or feet while the force begins elsewhere. A dropped stone can ignite at release, an asteroid falls from above a shadow, vines seek feet, a snare can shoot out of the **receiving** zone. A silence, transformation or quake may have no projectile. A player-level gift can touch their hero, a physical card goes to a hand, a resource pulse can finish at the meter.
4. Choose timing from mass, elasticity and intention. Gravity accelerates down. Lightning is a broken flash with a dark gap. Thread has slack on the way out, tension on the return. A damaging delivery lands hard. A reward leaves the actual hit point, travels more gently, settles with a glint and has no damage recoil. Different forces deserve different curves, sizes, colors and beat lengths. Count what the text counts. Repeated damage and a fan of rewards are different actions.
5. Draw the few decisive poses first. Keep one unmistakable silhouette at game scale. Separate a 12 FPS animated head or contour, a short physical Shuriken wake and sparse fragments. Use 60 Hz motion on the grid. Tie response to contact and real body dimensions. Press a heavy target down before rebound, push along a gust, flinch twice for a double stroke, let a heal rise. An eye usually moves one pixel. Keep long flashes off faces. A unit remains visible unless a replacement pose takes its place.
6. Decide the ending. Show the new location, reveal, dissipate or sustain. For a genuine ongoing ensnarement land a line, weave an open mesh around shoulders and feet, then use a separate status drawing through removal. For return, close the mesh into a small cocoon only when hiding the unit and pull it into its destination. Avoid an invented ongoing debuff. Spell VFX draw the outcome. The rules engine owns cards, damage, death and zone changes.

## Runnable starting points

Choose by mechanics, then adapt to the actual card. The Python file contains a sample turn at the bottom. Each `vfxStudy` emits its own editable cels, plan, art, coverage, size report and turn.

| Study | What the viewer should understand |
| --- | --- |
| [coin-toss](coin-toss.py) | Yasha releases a hot spinning coin from the card drop. It strikes one enemy for 2. Fire breaks off. Two smaller cool gold coins emerge from that exact strike, drift on opposing curves to both champions and gleam. One damage contact. Each player receives a zero-cost Gold Coin which discounts their next card. |
| [lunstone](lunstone.py) | A different spell. A released blue crystal arcs to its owner's hero, then a glint lands at the Lun meter. The extra Lun this turn would pay for the four-cost unit beside it. No enemy hit. |
| [web-wrap](web-wrap.py) | The opponent's hand sends two threads toward a chosen and a random enemy. Open net, tight white bundles, taut pull, knot at hand. Try a second take with nine cards in their hand. One unit fits, the next goes to the graveyard. |
| [asteroid-impact](asteroid-impact.py) | An omen gathers over the feet. A rock drops from above the crown and throws jagged debris out of the floor. This example studies the primary slam. For a resolved excess branch send additional fragments from the crater to the actual secondary recipients. |
| [earthshake](earthshake.py) | Stamp at the feet, stagger floor fractures across only the enemy row. Each body lifts and settles. The draw belongs to the hand, separate from the damage wave. |
| [lightning-strike](lightning-strike.py) | A leader forks from the sky into the crown. Flash, gap, return stroke, settle. |
| [grim-vortex](grim-vortex.py) | Both sides are affected. Curl local arcs inward, stagger the pull slightly and let the last sparks fall into the empty center. |

For homing volleys, feathered buffs, healing notes and split damage see [catalogue casts](catalogue-casts.md). For a new spell, do the reasoning above even when no starter shares its name.

## Make the real Unity player appear in chat

Use `run_workspace_python` with the selected `vfxStudy`. Keep each render in its own call. Create a fresh folder. For an existing project spell add `"--card", "spell_actual_id"` on every run. Inspect the private review, fix issues and preserve the SHA of the exact result.

```json
{
  "vfxStudy": "coin-toss",
  "code": "import subprocess,sys\np=write_vfx_study('/workspace/artifacts/vfx/toss-01')\nsubprocess.run([sys.executable,p],check=True)",
  "inspectPng": ["/workspace/artifacts/vfx/toss-01/review/effect-filmstrip.png"]
}
```

Call **build_spell_vfx** with the last JSON line, including `previewOnly:true`, `hierarchyPath`, `hierarchySha256`, `effectCategory` and `battlefieldStudy`. This tool call embeds the real recorded Unity battlefield in this conversation. Use one call for each turn the user should see. Skip stand-alone file links and tiny stage previews for board-dependent scenes. A self-contained study can use a real catalogue spell without creating a project card. Never report a save or a match result for a recording.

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

- Use real project or catalogue IDs. `player0` casts. The source is inserted automatically. Its other hand cards are `handCardIds`. The opposing hand uses anonymous backs. Each seat may specify `deckCount`, `graveyardCount`, `maxHp` and up to seven units. Order the units as they should appear.
- `targets` lists resolved actors in story order. Index 0 is the first unit of that player, -1 is their hero. Use [] for self. For a row enumerate the affected units. Include each actor once and script repeats. For a return specify `{"player":1,"index":0,"exit":"return"}` on each departing unit. The planner counts free slots in order. Use `exit:"discard"` for a forced discard. One graveyard redirect per take is supported. For an entire discard wave use each actor's `graveyard` directly. Include an existing graveyard pile on late turns so the tombstone is visible.
- Set a launch target for every actual consequence needing a body. Decorative flights do not need an extra target or contact. Record representative random choices explicitly. An effect loops against the same before-state. A full rules test or changing hand, HP or Lun totals requires a match.
- In the agent sandbox inspect `splash.json`, `lint.json`, the cels and full filmstrip. Check `contactToActorSizeRatio` (aim for 0.45–1.50), clipped frames, opaque coverage on visible actors and cleanup. Preserve raw composite warnings. A thread spanning the board can have a large whole-cast box and a small local hit. Resolve true pitch errors mathematically and redraw wrong silhouettes. For missed lines exercise the other recipient sizes. For a reviewed project attachment reuse the unchanged path and SHA, omit `battlefieldStudy`, set `previewOnly:false` and use normal art approval.

## Script vocabulary

Keep reusable burst and wake emitters in an inactive parent named `Templates` with active children. Unity clones the named children on cue. Leaving a looping template live can paint a stray spark at board center even when the filmstrip looks clean. Check a full turn and an idle frame.

All names below refer to measured, read-only camera-plane points. Keep the `slot` on offset endpoints and use plain coordinates for cubic handles. Units can supply hand, feet, crown, center and return sockets through Unity's `VfxActorAnchors`. Fallbacks project the actual sprite and respect facing. A fresh local card drag supplies `drop`. A recording without the gesture uses a point between hand and hero.

- `ctx.source` and each member of `ctx.targets` have `center`, `feet`, `crown`, `hand` (casting hand), `owner_hand` (card zone), `opposing_hand`, `hero`, `opposing_hero`, `graveyard`, `lun`, `drop`, `destination`. Older `cast` and `torso` are still valid. Use `s.hero` and `s.opposing_hero` for symmetric rewards even if the hit was friendly.
- In `plan_launch`, `local hit=p:strand("#edeaff",t.destination,t.center,2,4,7,6,12)` draws one pixel of thread. Arguments after the two endpoints are start, grow, hold and retract in 12 Hz ticks, then signed sag in art pixels. The return value is arrival at the body. Call `p:contact(t,hit)`. Start the cocoon's reverse flight at `hit+7` for six ticks to keep it tethered.
- `p:conceal(t,hit+3,15)` temporarily hides a resolved recipient while replacement art is on screen. Hide once per actor. Rewind and disposal restore the view. Give the replacement a closed pose before concealing and keep it until arrival. A clip or a flash at a raw tick can trigger a direct hit without any flight.
- [scene_cast.py](scene_cast.py) implements recipient fitting. [The Luau playbook](luau-playbook.md) covers hooks, cels, script validation and coverage.
