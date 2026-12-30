# Direct a spell in the Workshop

Use this with [the VFX runtime and drawing reference](vfx-runtime.md). For a project card replace `spell_my_card` below with its key. The first pass is read-only. For a standalone study use a local identifier in `spellsource-vfx init`, render in the sandbox and stop before `build_spell_vfx`, which requires an existing project card. For a standalone study, include the actual animation and any useful cels or filmstrip from `/workspace/artifacts/` in one reply. The Workshop groups them into one player. For a project spell let `build_spell_vfx` show its own preview. The agent manages the files and passes the checked hierarchy through the normal proposal and approval flow.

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
5. Pass the last JSON line directly to `build_spell_vfx`. A full run prints a preview request. A check prints a validation request. The path preserves all custom textures and code. The digest catches changed files. Recheck the real Unity preview, then use the same arguments with `previewOnly: false` to attach, following the project's artwork confirmation. A digest mismatch means you need a new preview. Never paste a binary placeholder into a hierarchy.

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
4. In chat, select a time and use **Compare in Unity** for the corresponding WebGL sample. Use **Preview effect on the battlefield** to judge actor tags, relative size, dimetric travel and occlusion. Record two seconds and attach the frames that show a problem. To edit a draft, open **+ → Pixel art & VFX** in the conversation. In the studio, use **Check Luau** then **Scrub in Unity WebGL**. A change to the draft invalidates the previous check.
5. Adjust one variable and render again. For a final attachment reuse the reviewed input with `previewOnly: false` and no `validateOnly`. Keep all source and assets intact. Respect the artwork confirmation. Verify the returned revision and use the saved card in a battlefield cast.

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

For an API preflight, POST `operation: "validate_vfx"` with `cardKey` and one of `hierarchyJson` or `statusVisualJson` to the authenticated `/api/authoring/projects` route. A successful response returns the compiled JSON and `validation`. Fix a 422 diagnostic in the source before trying again.
