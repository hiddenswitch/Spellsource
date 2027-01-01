# Direct a spell in the Workshop

Use this with [the VFX runtime and drawing reference](vfx-runtime.md). Replace `spell_my_card` with the actual project or catalogue key. To show the card in play, start with [a Unity turn](battlefield-casts.md) and preview it with `build_spell_vfx`. For a standalone study without a card, choose a local identifier in `spellsource-vfx init` and [present the sandbox render](vfx-runtime.md#present-a-cast).

## Start in the coding sandbox

For multiple missiles or a splash that follows the recipient's dimensions, use [the catalogue studies](catalogue-casts.md). Check `splash.json` at contact, two ticks later and at the end. Follow the supplied target occurrences in order. Reserve one contact per occurrence and keep earlier decorative sparks separate.

For ready-to-edit **layered casts** use the [four study recipes](layered-casts.md) with `run_workspace_python.vfxStudy`. Each plan selects smaller drawings for tiny recipients, marks one contact per flight and separates the primary gesture from the particle trails. For a basic arc, a returning ember or an aura use the CLI below. Choose one starting point per folder.

Use `run_workspace_python` with this code. Choose an unused folder for each direction. Run the initialization line once, then rerun only your own study. The sandbox already contains the studies, the native Luau VM and Unity.

```python
from pathlib import Path
from subprocess import run
import sys

d = Path("/workspace/artifacts/vfx/recall")
run(["spellsource-vfx", "init", "ember-recall", "--out-dir", d,
     "--spell-card-id", "spell_my_card"], check=True)  # first run only
run([sys.executable, d / "study.py"], check=True)
```

For a distinctive 4–8 px motif, [guide Krea with a 1× PNG on a 128×128 canvas](vfx-runtime.md#tiny-fragments-and-krea-2). Import one reviewed 8×8 cell as the key pose. Hand-place 1–3 px accents and draw the decay cels by hand on the same pivot. Let Luau time the release and Shuriken move the pieces.

In that same tool call set `inspectPng` to `["/workspace/artifacts/vfx/recall/cels.png", "/workspace/artifacts/vfx/recall/review/effect-filmstrip.png"]`. Read the actual pixels. The first image shows the painted and procedural cels at 1× and integer zoom. The second shows the Unity composition on actors. A subsequent call with `code: "pass"` can inspect two more PNGs, including crops or comparisons you wrote with Pillow. Keep whole-pixel scaling and use nearest-neighbor.

1. Choose one gesture. Inspect the script before changing it. In Ember Recall, lowering the return dip changes the curve while keeping the impact fixed. For a new silhouette edit `ember-cels.luau` or the tagged Aseprite strips in `cels/`. The original `control.json` stays available for comparison.
2. Change emitter settings in `tune(spec)` in the local `study.py`. Put builder flags in `study.json`. The next run regenerates `effect.json` from those sources. Preserve the source files between calls. Edit nested cels with `spellsource_art_mcp.aseprite_codec`. Besprited uses the basename at the artifact root, so follow the [file handoff](vfx-runtime.md#iterate-in-the-sandbox) before opening a study cel there.
3. Rerun `python3 study.py --check` for rapid feedback. Read `coverage.json` for per-line hits and misses, and `lint.json` for each sheet's pitch and painted bounds. Use `--probe-target-card-id hero_my_variant` for conditional paths. Errors stop the run. Review output from the latest successful run only.
4. Rerun without `--check` for the filmstrip, animated WebP, HTML and metrics in `review/`. Use `--compare` for the unscripted control. Try `--target "Floating Eye"` and `--target "Tank Demon"` in separate calls. Inspect or copy each result before rerendering. Each Python call has 15 seconds and 16 KiB of text output. Print specific measurements and use `inspectPng` for images.
5. Read the last JSON line. A check prints validation arguments. A full run prints preview arguments with `hierarchyPath` and `hierarchySha256`. Pass them to `build_spell_vfx` for a project card. For a project or catalogue turn include [a suitable `battlefieldStudy`](battlefield-casts.md#design-a-different-position). If the digest changes, inspect the new artifact and preview again.

## Probe a preset directly

```json
{
  "cardKey": "spell_my_card",
  "effectCategory": "PROJECTILE",
  "luauPreset": "ember-recall",
  "validateOnly": true
}
```

Call `build_spell_vfx` with that input. It returns editable `luauScript` source and `luauValidation` without starting Unity, proposing artwork or writing a revision. For custom code, remove `luauPreset` and pass the edited `luauScript` object in its place. Keep source for the plan and each procedural sprite. The API compiles it for the browser and regenerates the horizontal PNG strips. Never copy a base64 placeholder from a tool summary.

| Gesture | Inputs for the first pass | First change worth trying |
| --- | --- | --- |
| [Classic Arc](classic-arc.luau) | `PROJECTILE`, `luauPreset: "classic-arc"` | Lower only the second handle. Check whether the head still reads during the dive. |
| [Ember Recall](ember-recall.luau) and [Ember cels](ember-cels.luau) | `PROJECTILE`, `luauPreset: "ember-recall"` with default sheets | Change the return dip or its four 9×9 drawings. Keep one hit per target and one returning ember per volley. |
| [Rim Light](rim-light.luau) and [Glint cels](glint-cels.luau) | `BUFF_AURA`, `referenceSheet: "status_enchanted_aura"`, `luauPreset: "rim-light"`, `fitActor: "Dryad"`, `target: "Dryad"` | Move the 7×7 glints along opposite edges. Leave a pause between them so the face stays dominant. |

The same files are readable under `spellsource://skills/spellsource-art/references/`. The sandbox command `spellsource-vfx init` copies the selected sources into your working directory.

## Animate a card or stat

Use `spellsource-vfx init badge-relay --out-dir /workspace/artifacts/vfx/relay` for an editable **local study**. Run its `study.py` and pass the resulting hierarchy path and digest to `build_spell_vfx`. The three `luauPreset` names above are the direct API shortcuts.

The cost buys a ward. A small glint peaks on `ctx.source.mana_badge` before a blue diamond flies to `ally.base_card`. One contact sets off three glints two cels apart on `ally.attack_badge`, `ally.health_badge` and `ally.icon_tray`. Each point follows its holder after layout. Keep only the beats that explain this card. For a heal, light Health alone. For mana delivered to the player's pool, use the [board's Lun point](battlefield-casts.md). The five actor sockets are available on both the source and each target.

Put persistent icons and conditional pulses in `cardDesc.art.cardLayoutJson`. Keep one-shot motion in the spell plan. For a warded card, try this in `run_workspace_python` and inspect `mark.png` at 1× and 8×.

```python
from pathlib import Path
from subprocess import run
import json

d = Path("/workspace/artifacts/vfx/ward")
d.mkdir(parents=True, exist_ok=True)
layout = {
    "luauScript": {"source": """
return function(ctx)
    local dock = ctx.is_battlefield and "above_stats" or "middle_band"
    return {
        elements = {iconTray = {dock = dock}},
        trayIcons = {{id = "ward", sprite = "TideMark", order = 1}}
    }
end"""},
    "proceduralSprites": [{
        "name": "TideMark", "width": 9, "height": 9, "frameCount": 1,
        "source": """
return function(frame)
    for y = 0, 8 do
        local half = math.min(y, 8 - y)
        canvas.line("front", 4-half, y, 4+half, y, 42, 43, 98, 255)
        if half >= 1 then
            canvas.line("front", 5-half, y, 3+half, y, 74, 222, 232, 255)
        end
    end
    canvas.line("front", 4, 3, 4, 5, 255, 255, 234, 255)
end"""
    }]
}
raw = json.dumps(layout)
run(["spellsource-vfx", "validate", "--card-layout", "-", "--proof", d / "mark.png"],
    input=raw, text=True, check=True)
```

Check each program's line coverage. Omit `--proof` for layouts without procedural sheets. Use the source string `raw` once as `entity.art.cardLayoutJson` in a hand render payload. Run `spellsource-vfx hand payload.json --out hand.png`. The CLI compiles in memory. Save the same source in `cardDesc.art.cardLayoutJson` through `upsert_cards`. Preserve unrelated art and layout fields on edits.

Check the occupied portrait area and the numbers at game scale. Move the tray to the footer if it cuts across the illustration. The filmstrip uses stand-in actors. Verify the custom socket positions in [a Unity turn](battlefield-casts.md) with the actual card, two-digit values and the opposing viewpoint.

## Choose the owner of each movement

* Paint expression, energy silhouettes, glints and breakup in Aseprite or Besprited. Use 12 FPS cels. The repeating millisecond durations are 83, 84, 83. Keep a stable pivot, one deliberate brightest cluster and a darker leading outline where the background is bright. Draw 3×3 and 5×5 chips at their final size. Check transparent corners and silhouettes at 1×.
* Use a procedural sprite when a rule makes a better drawing. A callback receives a zero-based frame and total count. Use `canvas.pset("front", x, y, r, g, b, a)` on the integer grid with Y up. Map the top row of a text drawing to `height - 1`. Use a tiny fixed palette. Confirm cel order and handedness in Unity.
* Let the hierarchy control emitters, particle velocity, gravity, sorting and sheet binding. Let one readable head lead. Sparse short-lived fragments should fall out of the wake. Reduce the wake before enlarging the head. Use the pitch lint before changing any transforms.
* Use API 3 for timing and paths. Write functions that return a schedule via `p:` calls, with integer cel ticks. A tick is five 60 Hz motion samples. Keep subpixel curve math until Unity snaps the final drawing. Use API 2 event hooks for the legacy `fx.` feedback commands such as flash, outline and hit shake. Keep one API version per program. See [method signatures, budgets and event slots](vfx-runtime.md#scripted-choreography-with-luau-api-3).

## Score the phases

1. In `plan_cast` the target list is empty. Play a caster tag or cue. Let the anticipation establish direction.
2. In `plan_launch` iterate ordered target occurrences with `ipairs`. Start at `ctx.release_tick`. Choose [the physical socket](battlefield-casts.md) and keep its slot on the endpoint. A direct slam can use a timed contact. A tether can use `p:strand` and a departing actor can use `p:conceal`. The two handles are points in source-relative art pixels. The built-in `Missile` carries its own wake. Named inline strips can add a named emitter. The default Ember example needs `Sparks` and `pixel_sigil`. Check bindings again if you replace a sheet or rename a node.
3. Mark contact with `local hit = p:contact(actor, flight)`. Put the first impact mark on that tick. Keep the contact distinct from any decorative return. Use `plan_reaction` for a relative recoil or tag on the one contacted actor. These hooks control presentation only.
4. In `plan_status` use `ctx.targets[1]` and the actor dimensions. Keep opaque accents off eyes and equipment. Check the seam, refresh and removal, then inspect the actual battlefield with other outlines enabled. Use the separate status compositor for strands that must wrap the silhouette.

## Validate, render, then decide

1. Inspect `luauValidation.hooks`, `bindings` and each `programs[].coverage`. Binding prefixes 0, 1, 2 and 3 mean cast, launch, reaction and status. Hook bits are 1, 2, 4 and 8. The VM counts executable source lines starting at 1. `covered` and `total` are line counts, `hits` maps source lines to counts, and `missed` lists unreached lines. The counters aggregate synthetic hero and minion probes including a three-target launch, or every generated cel for a sprite. The probes use the script seed. A missing measurement is shown as unavailable.
2. The tool, studio and revision check bind `spell_card_id` to the selected card key. Check again when reusing a script on another spell. For a conditional actor branch, add `"probeTargetCardId": "hero_my_variant"` and validate again. This adds that ID as both a hero and a minion. It has no effect on saved code or the rendered actors. Report any remaining important gaps. A line hit proves neither complete branch coverage nor correct live behavior.
3. Remove `validateOnly`, set `previewOnly: true`, then inspect the Unity filmstrip, the 60 FPS animation and `vfxPreview.metrics`. Check `playback` (`plan` or `events`), `scriptApi`, `motionFps`, `celFps`, `cues`, `contacts` and `eventTrace`. A source-only fallback or `not_evaluated` cannot verify the script. Compare the same hierarchy on Floating Eye and Tank Demon. Scrub just before, at, and just after contact. Watch for a missing head, double strike, lost wake, clipped rim or lingering pixels.
4. For a filmstrip use **Compare in Unity** at the chosen time. On a [battlefield preview](preview-inputs.md) check actor tags, relative size, depth and occlusion from both seats. Use **Record** to isolate a problem. Optional studio checks are available under **+ → Pixel art & VFX** with **Check Luau** and **Scrub in Unity WebGL**. Recheck after edits.
5. Adjust one variable and render again. Stop after review for previews and catalogue studies. For an unpublished project card, attach the reviewed effect by default. For a published card, attach only with an explicit assignment request or matching approval. Reuse the checked hierarchy and digest with `previewOnly: false`. Omit `battlefieldStudy` and `validateOnly`. Verify the returned revision and use the saved card in play.

### Read a real comparison

On the default Dryad → Dreadnaught review plane, Ember Recall launches at tick 1, contacts at tick 7, and starts the decorative return at tick 8. The actual battlefield recomputes the path for each target. Use the contact cue as the reference when distances change.

| What to inspect | What a good sample shows | Where to look if it fails |
| --- | --- | --- |
| 333 ms, then rewind to 333 ms | Identical head and wake. The fourth painted head is `headCel: 3` in the JSON. | A drifting wake suggests simulation is integrating rounded display coordinates or using a new seed. |
| 583 → 667 → 833 ms | One contact. `targetOffsetPx` steps from `[2,0]` to `[1,0]` to `[0,0]`. The returning ember carries no extra hit. | Check reaction timing, the sign of travel, and duplicate contact calls. |
| 1333 ms | The actor is at rest. `afterEndOccupiedPixels` is zero. | Check delays, emitter lifetimes, loop flags and the final cel. |

In a sandbox screenshot comparison, isolate the two equal-size actor panels and ignore the filmstrip's one-texel border. Measure uniform physical pixel blocks at the displayed pitch before comparing the same 60 Hz sample. A changed trail speck and a shifted actor outline have very different consequences. Check the changed pixels around the actor separately.

For a manual build, run these commands in the initialized Ember directory.

```sh
spellsource-vfx build --name Control --category PROJECTILE --out control.json
spellsource-vfx build --name Recall --category PROJECTILE --plan ember-recall.luau \
  --procedural Ember:9x9x4=ember-cels.luau --out recall.json
spellsource-vfx validate recall.json --spell-card-id spell_my_card --proof cels.png
spellsource-vfx lint recall.json --spell-card-id spell_my_card --max-ink Ember=9x7
spellsource-vfx render recall.json --compare control.json --spell-card-id spell_my_card \
  --caster Dryad --target Dreadnaught --frames 12 --review --out-dir review
```

`validate` checks hierarchy invariants, executes Luau probes and returns coverage. `lint` also measures fresh procedural drawings. Use `spellsource-vfx validate --status companion.luau` for a static status. The API repeats preflight and generates the browser bytecode. If a check fails, fix the reported hook, line or binding before retrying.

## Draw a status on the actor mask

For an animated halo use `plan_status`. For a mark that follows irregular edges use the separate v1 `art.statusVisualJson` companion. The compositor calls it at tick zero. A successful draw replaces that status's declarative drawing. Keep a usable declarative fallback and an opacity budget.

Start with a pale, two-tone fastening just outside the left edge at the lower third. Test the row for real ink, skip protected areas, and reserve two pixels of left padding.

```lua
return function()
    local y = math.floor(height / 3)
    for x = 2, width - 1 do
        if canvas.is_ink(x, y) then
            if not canvas.is_protected(x, y) then
                canvas.pset("back", x - 2, y, 98, 86, 131, 255)
                canvas.pset("back", x - 1, y, 225, 231, 248, 255)
            end
            break
        end
    end
end
```

1. Call `build_spell_vfx({cardKey, validateOnly: true, statusCompanion: {source, seed: 1963}})`. Read `luauValidation.programs[0]`. These two probes use synthetic 15×15 and 54×75 masks. They cannot judge an actual eye, weapon or silhouette.
2. Set `luauCompanion: {apiVersion: 1, source, seed: 1963}` inside the status visual object. Serialize it once as `cardDesc.art.statusVisualJson` using the card-editing tool. The revision API recompiles the source. Do not paste bytecode into a patch.
3. Inspect the equipped actor in the battlefield at rest, on movement, with a shield, and on removal. Verify that the knots sit against the edge. Check both a tiny actor and a tall actor. Keep the lighter pixel nearest the body.

In Workshop use `build_spell_vfx` with `validateOnly: true`. API clients can call the authenticated GraphQL mutation `mutateAuthoringProjectAction(operation: "validate_vfx", payloadJson: $payload)`. Serialize `cardKey` and exactly one of `hierarchyJson` or `statusVisualJson` into the payload string. Parse the returned JSON string. Check `status` and `validation`, correct diagnostics in the source and rerun before saving.
