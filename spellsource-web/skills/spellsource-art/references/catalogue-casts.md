# Volleys, target-sized impacts and reactions

Pick a spell by what it does to the recipient. Read the actual card before inventing a cue. The source material for these studies is the collectible catalogue under `spellsource-cards-git/src/main/resources/cards/collectible`. Each example uses the real card key by default. Running it in the sandbox only creates private study files.

## Choose a cast from the rules

For any board study start with [the battlefield playbook](battlefield-casts.md). Each example is a composition to adapt. Use the seven scene starters for complete recorded turns. For a new one choose a turn, draw the required material and change the launch, contact and exit cues.

## Studies to try

| Pass as `vfxStudy` | Card key | Gesture to watch | What moves the target |
| --- | --- | --- | --- |
| [chaos-bolts](chaos-bolts.py) | `spell_chaos_bolts` | Two hollow witchfire darts take opposite curves. A small spark leads a broken hexagon by two ticks. | Kick up and away, then catch the recoil. |
| [8th-heaven-formation](8th-heaven-formation.py) | `spell_8th_heaven_formation` | Four pairs of winged seals close in. Eight compass points open around the body. This studies the split-damage branch. | Brief downward compression and a smaller rebound. |
| [soundwaves](soundwaves.py) | `spell_soundwaves` | Two fronts carry coral arcs and little notes. The second opens the arcs to either side of the face. | A push, a reverse beat, then a small echo. |
| [lightning-strike](lightning-strike.py) | `spell_lightning_strike` | A bent spark forks over both shoulders. Leave a one-cel gap before the return stroke. | Two sharp opposing jolts and a delayed aftershock. |
| [asteroid-impact](asteroid-impact.py) | `spell_asteroid_impact` | A shadow widens before a rock descends from above the target. Hot fragments rise out of a flat ground ring. This is the primary strike. | Drop four pixels on a large actor, rebound two, settle one. |
| [poison-dart](poison-dart.py) | `spell_poison_dart` | A feathered barb drives home almost level. Paired fangs curl inward, then venom drops. | A quick flinch followed by a slow sag. |
| [coin-toss](coin-toss.py) | `spell_coin_toss` | One fiery spin from the drop lands hard. Smaller gold coins coast from the strike to both heroes. | Recoil once. Only a glint for each reward. |
| [web-wrap](web-wrap.py) | `spell_web_wrap` | Threads start at the opponent's hand or the receiving graveyard. | Coil around both targets, turn them into white cocoons and reel them into the correct zone. |
| [winds-grace](winds-grace.py) | `spell_wind_s_grace` | A swallow swoops under the lane. The white feathers unfold on the recipient. | Lift and sidestep, without a damage tag. |
| [healing-word](healing-word.py) | `spell_healing_word` | A turquoise quaver becomes ascending crosses and two gold lights. | A delayed, gentle rise. Leave the cast free of a hit flinch. |

The sandbox filmstrip isolates the gesture on a review actor. For a board-wide spell, use a [Unity turn](battlefield-casts.md) to show all intended recipients together. A spell preview illustrates the selected outcomes. Use a real playtest to establish targeting, damage, deaths, buffs and follow-up effects.

## Run a study

Pass these fields to `run_workspace_python` once per new idea. Pick a fresh folder. The helper writes the selected example as `study.py` alongside [spell_study.py](spell_study.py), [splash_review.py](splash_review.py) and [layered_casts.py](layered_casts.py).

```json
{
  "vfxStudy": "chaos-bolts",
  "code": "import subprocess, sys\nstudy = write_vfx_study('/workspace/artifacts/vfx/bolts-01')\nsubprocess.run([sys.executable, study], check=True)",
  "inspectPng": ["/workspace/artifacts/vfx/bolts-01/review/effect-filmstrip.png"]
}
```

For a new project spell, add `"--card", "spell_your_actual_key"` on every run. To try another recipient, omit `vfxStudy`, set `study` to the existing script path and add `"--target", "Floating Eye"`. Copy `review/` and `splash.json` before rerunning. Use a separate call per render. Edit the existing Aseprite cels, emitters or `plan.luau` as in the [layering guide](layered-casts.md). The saved plan and cels have priority when rerunning the script. Change a recipe's drawing code before the first run or use a fresh folder for a new design.

## Fit the splash to the actor

A splash belongs to the body it hits. Start with a spark at the torso, send the bright ink to the edges within two ticks and let a few delayed fragments cross the outline. A heavy ground strike can spread at the feet. A needle should leave a narrow puncture. Look at both at play size.

1. For each resolved actor use **both** `width_px` and `height_px`. The examples take the smaller of height and 1.5 times width, with a 28×40 fallback for missing dimensions. Choose a new drawing for a different footprint. Keep all sheet imports at 50 PPU, point sampling, integer marks, a stable pivot and unit transforms.
2. Prepare distinct six-cel splashes for Floating Eye 15×15, Bogling 22×23, Cat 21×32, Dryad 28×40, Dreadnaught 43×59 and Tank Demon 54×75. The six clips are named `Bloom15` through `Bloom75`. Inspect tiny references at native size. Drop a secondary arc, use fewer chips, pull the launch points inward or shorten the trail. Avoid shrinking a finished sheet. For unusually wide or narrow custom targets, draw another silhouette-specific variant.
3. Scrub first contact, contact + 83 ms, + 167 ms and the empty tail. Keep faces and weapons legible. Compare the same saved hierarchy against the smallest and largest recipients. A fixed ring that fits one enemy is insufficient for a spell with arbitrary targets.
4. Inspect `splash.json`, `lint.json`, `coverage.json` and the actual frames. The example review checks the largest post-contact ink extent against the actor's longest side. Its working range is 0.45–1.50, with at most 45% opaque coverage at the flash and 35% after two ticks. These are starting points for these bursts. A dramatic stroke still needs a clear silhouette. If the drawing is too big, redraw it. If pixel pitch is wrong, correct the import or transform math.
5. On a volley the full flight box can span nearly the entire lane. The report retains the raw Unity warning. It distinguishes an `oversized_effect` peak with simultaneous in-flight heads from the actual splash, checks the latter separately and preserves pitch, clipping and other failures. Read the cue times. Unity's filmstrip phase label follows the first missile. Use the delivered contact time to evaluate the final bloom.

## Multiple missiles, one resolved hit per occurrence

In a [preview position](preview-inputs.md), list each actor once in `battlefieldStudy.targets`. In live play, API 3 supplies ordered target occurrences to `plan_launch`. Respect repeated actors and retain the slot of each occurrence when offsetting its socket. For the single-actor demo, each row in `paths` gives launch delay, first and second perpendicular curve offsets in art pixels, and travel time in 12 Hz ticks over 150 pixels. The engine tweens at 60 Hz. Give simultaneous heads different paths. Stagger pairs by two ticks, shorten wakes and keep the brightest flash for the final arrival.

When one target gets a visual fan, use `p:flight` per head and use `p:clip` or `p:burst` for the first taps. Call `p:contact` once on the last arriving flight. Keep lanes ordered by arrival at short and long ranges. When the game supplies a list, allocate one missile and contact per occurrence. Multiplying the whole formation by every target obscures hits and can exceed the 16-flight budget. Check repeat targets and singletons in the native probes, then verify the actual match for gameplay timing.

## Move the recipient with intent

Choose the movement after deciding where the force comes from. Each row in `offsets` means horizontal kick along the lane, vertical kick, delay from contact and return duration. Offsets are art pixels. Positive Y rises. Delays and durations are cel ticks. The easing returns autonomously. Overlapping impulses add, so check `targetOffsetPx` through the last frame. Limit a tiny unit to one pixel per axis. Leave the camera still for a small hit.

API 3 handles the movement above with `p:offset` and actor tags with `p:tag`. The review actors use static reference art, so inspect tag animation on a live actor. The [separate API 2 feedback hooks](vfx-runtime.md) also offer a tint flash, pulsing rim, short hop, temporary status, shockwave, punch scale and camera shake. Use a separate API 2 program for those commands. Check pitch during scale effects. Do not mix `fx.*` calls into an API 3 plan.

## Present the actual renders

For a battlefield use `build_spell_vfx` with `battlefieldStudy`. For a specifically requested close-up comparison, copy each original WebP to a short unique filename such as `Chaos-bolts.webp`, `Eight-seals.webp` or `All-four.webp`. Use only letters, digits, dots, hyphens and underscores in filenames. Spaces and `%20` can leave the tab out. Put the Markdown links on a line together with the selected animation first. The Workshop groups them into one inline player. Preserve the timings when making a grid. Hold each cleared frame until the longest cast ends. Include separate originals for stepping and slow motion. For a finished project effect [attach the checked hierarchy](luau-playbook.md#validate-render-then-decide) with the printed path and digest.
