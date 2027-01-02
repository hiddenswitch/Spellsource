# Give a minion a signature move

First decide what is being requested. For “show me A attacking B”, [stage the attack](preview-inputs.md) immediately. Use the existing game animations. If the designer asks for a new slash, death, entry or reaction, bind art to the game event. Keep selection and hesitation in `battlefieldStudy.inputLuau`. The server still chooses legal targets, health changes, summons, triggers and deaths. Present one inline Unity turn. Never build a second board, HTML player or animation link to imitate a match.

## Choose the actor and the beat

The event belongs to the minion whose **card** you are editing. An animation can use a named Aseprite tag on that actor, a one-shot particle hierarchy, or both. The actor is always `ctx.source`. The second socket `ctx.targets[1]` is the other visible participant, falling back to the actor for a solo event. Never infer private hand faces from an ID.

| actorEvents key | When it runs | Art direction |
| --- | --- | --- |
| `attack` | The attacker commits, before damage | A readable windup and one contact. Augment for a weapon spark. Replace for a stationary archer or a spectral strike. |
| `afterAttack` | Attacker finishes exchanging damage | Recover a blade or let the last ember fall. A dead attacker may already be leaving. |
| `hit` | This actor takes damage, including retaliation | Keep the face visible. A replacement can change the debris. The number still rises. |
| `heal` | This actor receives healing | Rise from the feet with a short, open silhouette. |
| `summon` | A new actor arrives on the board | Open under its feet once. Loading a board or switching POV must not summon it again. |
| `cast` | A minion's damage spell resolves its shot and targets | Use the spell launch, flight, impact and recovery plan. Replace the usual missile with the whole action. |
| `trigger` | This minion fires a trigger | A concise accent near the signature feature. Keep simultaneous triggers readable. |
| `death` | The actor becomes destroyed | A replacement takes over the tombstone and final puff. A named death pose holds its last cel. Draw the departing ink before the slot is reused. |

Use `"mode":"augment"` (default) for an accent, `"mode":"replace"` to take over that event's presentation. An attack replacement removes the built-in lunge and attacker contact burst. Reactions belong to the defender. Game-state changes, ordinary layout and the amount labels still run. A missing tag alone falls back to normal playback. If you need to draw a new pose, edit the character's existing layered Aseprite source, preserve its canvas, baseline and Idle range, and supply a real tag. Validate the spelling against the file.

## Triggered spells

Read what the rule actually does. For “after you summon a minion, deal 1 damage to a random enemy”, put the action on the **source** minion. Supply `actorEvents.cast = {mode:"replace", hierarchy:spell}`, where `spell` is the same complete SpellVfx object a card would use. A Luau `plan_launch(ctx,p)` can coordinate source poses, movement, props, sounds and contact at the resolved victim. A projectile is optional. Omit any duplicate launch from `trigger`. A physical attack can use a different hierarchy at `attack` on this same minion.

There is one cast binding per actor. It runs on the engine’s MissileFired event, including triggered DamageSpell and MissilesSpell damage. A trigger notification alone does not identify the eventual victim. For verification, validate, attach to the draft and use `manage_game_session` to stage the source, a legal activator and targets on the correct sides. Exercise the actual rule, check the recipient and damage, then view the other seat. An attack study exercises this cast only if attacking fires that rule.

## Start with an editable study

For an optional slash study, call the Python sandbox with `vfxStudy:"moon-cut"`, `inspectPng:["/workspace/artifacts/moon/cels.png"]` and the following code. Choose a fresh folder per study.

```python
import subprocess, sys
study = write_vfx_study("/workspace/artifacts/moon")
subprocess.run([sys.executable, str(study)], check=True)
```

This produces [a complete actor.json generator](moon-cut.py), editable Glint, Nick and Cut Aseprite strips, a review sheet, and the exact path and digest to pass to the tool. Edit the files in `cels/`, then rerun the saved study.py without `vfxStudy`. It imports your pixels. Redraw new sizes in whole pixels. A 50-PPU texel stays the same size everywhere. Paint narrow highlights, leave negative space over faces, and match the faction palette. Use 83/84 ms cels with smooth 60 Hz movement. For a new tiny silhouette, use the Krea 2 reference workflow at 128×128 for an 8×8 or smaller fragment, then clean it at native size. For naturally scattering crumbs use Shuriken. For a deliberately broken slash use a cel strip. Avoid scaling the whole spray to enlarge one glint.

## Store and script

In CardScript, `cardDesc.art.particleHierarchyJson` is a JSON **string**. The artifact supplied to the tool contains its decoded object. Provide an actor-only envelope or include `actorEvents` alongside a complete existing spell hierarchy. Never nest a second actorEvents map. A minimal tag-only study is

```json
{"actorEvents":{"attack":{"mode":"replace","tag":"DrawBow"},"death":{"tag":"Dissolve"}}}
```

To add emitters or clips, set that event's `hierarchy` to a normal `{"schemaVersion":"1.0","effectCategory":"SpellVfx","root":{"name":"Crescent"},"inlineTextures":[]}` with actual particleSystem emitters or a local `luauScript`. Declare the script inside the event hierarchy with `apiVersion:3` and `source`. Use [the motion API](vfx-runtime.md) and name strips in that same hierarchy. One example for an attack with the Cut sheet is

```lua
return {
    plan_launch = function(ctx, p)
        local foe = ctx.targets[1]
        local hit = p:contact(foe, 2)
        p:clip("Cut", foe.torso, hit - 1)
    end
}
```

Tick 2 lands near the ordinary lunge apex. For a replacement use the real flight arrival tick. Use `ctx.source.feet` for a ground arrival or `ctx.source.cast` for a solo spark. Choose smaller art for short targets with `height_px`. The required entry point is `plan_launch` even for a death. Optional `plan_cast` and `plan_reaction` are local to that one shot. Keep motion bounded, avoid a contact on a solo effect, and never dispatch gameplay from Luau.

## Validate, preview and apply

1. Call `build_spell_vfx({cardKey, hierarchyPath, validateOnly:true})`. Read `actorEventValidation[hook].programs` for plan and sprite coverage. Correct missed branches, unbound clips and grids. The compiler cannot prove that the actor file has a tag or that this position will fire a trigger.
2. Use the exact `hierarchyPath` and returned `hierarchySha256` with `previewOnly:true` and the attack [battlefieldStudy example](preview-inputs.md#stage-a-physical-attack). For Moon Cut, put the wielder at player0.boardMinions[0] and set `attackerIndex:0`. For a death preview set `cardKey` to the defender and give the attacker enough damage. The index still picks the attacker. For a summon, use a real Aftermath which creates that project minion and a legal lethal attack. A staged actor already on the board will not fire a summon. For effects requiring a play from hand, use an appropriate game playtest.
3. Check both seats, manual activation, and the next loop. Compare the unchanged attack with the custom contact, label positions, surviving actor and cleared effects. Report what was actually exercised. Validate again after each edit. If the request is preview-only, stop here.
4. Attach the reviewed move to its unpublished project minion by default. Pass the minion key, path and digest with `previewOnly: false`. Omit `validateOnly` and `battlefieldStudy`. The tool preserves the portrait, existing hierarchy and unmentioned event keys. For a published minion, require an explicit assignment request or matching approval. For direct JSON revisions keep the complete art object and serialize once. Do not claim a save or publication from a preview.
