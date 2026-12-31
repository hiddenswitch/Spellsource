# Designing a layered spell

Start with a verb. A blessing **lifts**, a scythe **cuts**, ice **splits**, a seed **unfurls**. Tell the designer what they will see. Own the files, composition and verification yourself.

For arbitrary enemy sizes, multiple missiles or reactions, start from [the ten catalogue spells](catalogue-casts.md). Fit the splash using both dimensions of every target at runtime. Use the six-drawing examples to replace a two-size impact when its coverage varies too much. Measure the final burst separately from the spread between moving heads.

## Four editable studies

Pick the gesture closest to the brief. Change the silhouette, flight or breakup before treating a study as an original spell. All four have a hand cue, an animated head, independently moving Shuriken trails, a one-contact Luau flight and a layered hit. The same hierarchy selects smaller drawings for tiny recipients.

| Pass as `vfxStudy` | At the caster | In flight | On contact | Useful variation |
| --- | --- | --- | --- | --- |
| [jade-benediction](jade-benediction.py) | Two leaf tips frame a white glint. Gold pollen rises. | A winged lozenge floats along a high arc. Mint sparks thin out, crosses climb, gold falls. | A chalice opens under the actor. Three crosses rise at different heights and times. No recoil. | For a mana gift, replace crosses with hollow blue diamonds. Make one orbit the rim, then peel away. |
| [sunstone-cleave](sunstone-cleave.py) | Two curved brackets open around the hand. Filings fly off. | A hot speck hangs inside a hollow crescent. A narrow gold streak dips low, leaving dull copper chips behind. | The crescent sweeps up through a diagonal cut. An extra shower leaves the far tip two ticks later. | For an eclipse, retain the cutout, move the bright line inside the blade and let dark chips fall through the light. |
| [glacier-chisel](glacier-chisel.py) | A diamond contracts a tick before release. The frost flakes keep moving. | An almost straight, beveled spear draws a thin ice vein. Heavy spalls fall. Snow rises. | A sharp flash splits into two spires that climb the flanks one tick apart. The last ice breaks at the tips. | For a quarry strike, exchange ice for ochre wedges, drop the vapour and kick up a low fan of gravel. |
| [briarheart](briarheart.py) | Green shoots open around a pink bud. | A mint point leads a closed rose through an S curve. Leaves tumble, petals sink and dew catches the light. | Five notched petals open around a clear centre. Vines follow the flanks and loose petals fall away. | For poison, fold the petals inward, let the pod split, then send two green drops down opposite sides. |

## Start one in the existing coding sandbox

Use a fresh folder per idea. This example is a private study. For a project spell, append `"--card", "spell_your_key"` to the subprocess argument list using the card's actual key. Run one render per tool call.

```json
{
  "vfxStudy": "jade-benediction",
  "code": "import subprocess, sys\nstudy = write_vfx_study('/workspace/artifacts/vfx/jade-01')\nsubprocess.run([sys.executable, study], check=True)",
  "inspectPng": [
    "/workspace/artifacts/vfx/jade-01/cels.png",
    "/workspace/artifacts/vfx/jade-01/review/effect-filmstrip.png"
  ]
}
```

Supply these fields to `run_workspace_python`. The optional `vfxStudy` argument makes `write_vfx_study` available for that call. It writes `study.py` and [layered_casts.py](layered_casts.py) only when called and refuses existing directories. The first run creates `plan.luau` and the editable Aseprite clips under `cels/`. No installation or sandbox reset is needed.

Omit `vfxStudy` on later calls. Rerun with `subprocess.run([sys.executable, study, "--target", "Floating Eye"], check=True)`, setting `study` to the saved script path. Use `--check` during edits to skip Unity. Keep the same `--card` throughout a project. Save a copy of `review/` before comparing alternate runs.

| Edit | What to change |
| --- | --- |
| A contour, secondary chip or colour | Edit the corresponding file under `cels/`. Existing files take priority on rerun. To redraw from Python, start in a fresh folder or move only the affected strip to a backup before rerunning. |
| The number, weight or timing of particles | Edit the named `emit(...)` calls in `study.py`. Radius and offsets are in art pixels. Speeds and drift are px/s. Life and start delay are in 12 Hz ticks. Positive gravity pulls down. `rate` is particles/s. `order` sorts back to front. |
| The path, anticipation, contact or target response | Edit `plan.luau`. The two cubic handles are relative to the cast point. End at the original torso slot. Vary travel with distance. Each target gets one `p:contact`. Schedule decoration separately. |
| The whole theme | Start a new study. Change the palette and drawings in its Python file **before** first execution. Turn one of the sample variations into a new motion, such as a split or return. |

## Draw a family of marks

The Healing prefab combines Combat Marks with Crosses Even Size. One emitter holds a sparse shape while the other scatters short-lived accents. Try the following exercise before adding more emitters.

1. **Draw the head alone.** Make a positive shape and a distinctive gap. A crescent needs a hole large enough to see the floor through it. A hooked thorn needs a dark underside and a broad root. The earlier 7×4 thorn kept its span and gained a readable body by going from seven painted pixels to fifteen. Turn a good small fragment into a new, larger drawing if it needs to carry the spell.
2. **Choose two companions with different jobs.** One carries material, such as an ice chisel or folded petal. The other carries light, such as a two-pixel spark. Give them different fall directions, speeds, spacing or lifetimes. If muting one layer makes no difference, leave it out. A second copy of the same emitter at the same speed usually fattens the trail without adding motion.
3. **Echo the motif at three sizes.** The cutout at the hand becomes the crescent in flight and the curved cut at impact. Start with a 12–24 px leading pose on a large actor, a few 4–8 px fragments and 1–3 px pin lights. These are drawing sizes. Preserve 50 PPU, point sampling and unit transforms. A [guided 128×128 Krea pass](vfx-runtime.md#tiny-fragments-and-krea-2) can supply the first small pose. Redraw decay cels against a fixed pivot.
4. **Set a value order.** Put the palest cluster on the leading edge. Use one darker hue for the rear plane. Reserve the second colour for a few particles. Carry a two-pixel light down to a single dim pixel, then clear. Scrub the last cel for a bright first pose accidentally repeating. Paint solid tiny marks and empty gutters. Preserve a coloured sprite with white tint.
5. **Give the trail a length.** Start with `wake length ≈ speed in px/s × life in seconds`. At 300 px/s, two ticks produce about 50 px before drift. Draw the head at the front and scatter behind it in world space. Try one body streak and two or three isolated flecks at the tail. Shorten life before cutting all the colour. Tune density separately with `average live count ≈ rate × life`.
6. **Make contact a change of motion.** Stop feeding the wake. Switch forward motion to an upward lift, a slash across the path or a split along the ground. Let the centre open within one or two ticks. Stagger the secondaries and leave a short quiet interval. Keep the caster and target visible between peaks. A healing spell rarely needs a recoil.

## Test the idea before presenting it

- Watch the real Unity render at native size, then step through launch, midflight, first contact, contact + 2 ticks and the empty tail. The head should read at all headings. Test with one secondary emitter muted in a copy. Keep it only if you can name what the viewer loses.
- Inspect `coverage.json`, `lint.json` and `review/effect-metrics.json`. Look for an unbroken head, one delivered contact per target, independent particles, unit pitch, no clipping and zero occupied pixels after the end. Check eyes and equipment visually even when lint passes.
- Render the same saved hierarchy on a large and a small actor. The small branch uses separate `SmallHead` and `SmallHit` cels, a shorter wake and a light burst. The full head uses five directions with two poses each. If a target disappears, move the accent to the flanks, open the centre or redraw a smaller pose. Keep pixel pitch fixed.
- A standalone study can be shown with [the animation and filmstrip together](vfx-runtime.md#present-a-cast). For project work, pass the final printed path and digest to `build_spell_vfx` for a preview. For a finished project effect [attach the reviewed hierarchy](luau-playbook.md#validate-render-then-decide). The WebP stays a preview.
