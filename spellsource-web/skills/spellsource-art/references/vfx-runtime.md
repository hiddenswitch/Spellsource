# Spellsource VFX at 50 PPU with 12 FPS cels and 60 FPS motion

Choose the gesture that identifies the spell in a single frame. A cut should split along a diagonal. A nova should spread along the ground. An enchantment can be a single slow glint traveling around the silhouette. Remove any layer that competes with that gesture.

## Measure before editing

Start an [editable sandbox study](luau-playbook.md#start-in-the-coding-sandbox) in `run_workspace_python`, use a card with `art.particleHierarchyJson`, or start with the [playable two-layer example](particle-hierarchy-spec.json). `spellsource-vfx lint` reads all three. It emits JSON and exits 1 for findings. `validate` checks hierarchy invariants and runs the same native Luau probes as the save API. A valid hierarchy can still have incorrect pitch.

| Symptom | Evidence | Fix |
| --- | --- | --- |
| Every detail is enlarged, squeezed or uneven | `pitchXY` differs from [1, 1], Unity reports `non_native_pitch`, or a screenshot shows a different physical pixel width than neighboring art | Correct PPU, constant size or transform math. Render again. |
| A native-pitch drawing is too wide or tall | Compare `inkPx` by cel with the intended silhouette at 1×. Transparent padding is excluded. | Redraw the contour or change the cluster of lit pixels. Keep the pivot and pitch. |
| The cels fit, but the burst reaches other actors | Check `render.largestCompositeMs`, `effectBoundsPx`, active particles and the matching frame. A single pin can inflate the bounds. Composite bounds include overlapping phases. Unity isolates flight and impact for its warning. | Adjust launch radius, speed, direction or lifetime. For too many marks, reduce emission. |
| A correct-size mark hides the face | Compare `opaqueActorPct` over time and inspect eyes, weapon, interaction rims and pedestal. | Move the accent, cut a hole, reduce the hold or move detail behind the actor. |

**Do the math.** At native camera pitch each source texel covers one render pixel. At display time measure physical pixels per source pixel against the surrounding art at the same resolution and device pixel ratio. For Shuriken Sprites mode, pitch per axis is `50 × currentSize × abs(effectiveScale) / tileWidthPx`. Unity preserves aspect from the full tile width, including transparent gutters. At unit scale an 8×8 cell needs `startSize = 0.16` even when its drawing shrinks from five pixels to one. A 52×32 frost tile needs 1.04. Local uses emitter scale, Hierarchy includes ancestors, Shape leaves particle size alone. SpriteRenderer pitch is `50 × abs(lossyScale) / spritePPU`. Prefer unit transforms, fixed gradients, point filtering and zero arbitrary rotation. Draw changes in shape into cels.

```sh
spellsource-vfx lint effect.json
# Optional. Emit a new standalone spec, preserving PNG bytes, positions and animation.
spellsource-vfx lint effect.json --fix-pitch corrected.json
spellsource-vfx render corrected.json --name check --target Cat --frames 12 --out-dir review --review
spellsource-vfx lint corrected.json --metrics review/check-metrics.json
```

Repair handles inline PPU and constant particle widths with a known uniform scale. It refuses to overwrite a file. Review any remaining findings. Nonuniform transforms, size curves, external sprites and rotations need inspection. A source already painted in doubled blocks can pass the math check. Inspect the source and a screenshot at intended display size. `oversized_effect` and `undersized_effect` describe a broad 0.4–1.6× actor footprint guideline. **Never change pitch to silence a footprint warning.**

## Compose one effect

Start with [the card's rules and battlefield](battlefield-casts.md). Find the point of origin, each contact and what remains afterward. For a projectile, [layered studies](layered-casts.md) show how to give light and material separate motion. For volleys and target-sized splashes see [catalogue studies](catalogue-casts.md). The `vfxStudy` option on `run_workspace_python` supplies editable drawings, the Shuriken hierarchy builder and the Luau plan.

Use `build_spell_vfx` with `previewOnly: true`. Choose a complete `referenceSheet` or `animationCardKey`, or compose `clips` with one source per role. A projectile accepts cast, head, wake, hit and fragment. Impact and nova accept hit and fragment. A loop accepts aura. Omitted roles use the starter choreography. A supplied hit can stand alone. Add a fragment only if the motion needs it.

```json
{
  "cardKey": "spell_ice_bolt",
  "effectCategory": "PROJECTILE",
  "previewOnly": true,
  "caster": "Dryad",
  "target": "Cat",
  "fitActor": "Cat",
  "colorStopsHex": ["#30316b", "#4065b4", "#55dacb", "#e6ffff"],
  "clips": [
    {"role": "head", "referenceSheet": "spell_arcane_missile", "tag": "missile_bolt_head"},
    {"role": "wake", "referenceSheet": "spell_arcane_missile", "tag": "missile_trail_mote"},
    {"role": "fragment", "referenceSheet": "combat_fragments", "tag": "frost_spall"}
  ]
}
```

- `spell_arcane_missile` has 16 cels at 20×20. The whole library adds a faceted directional body beneath its bright animated core. For a simpler bolt, select just the head and wake tags.
- `spell_buff_applied` raises a crest. `spell_frost_nova` opens with a low flash and throws ice from the flanks. Compact fits draw the wave with tiny chips in place of the 48 px ring.
- `status_enchanted_aura`, `status_frozen_ice` and `status_shroud_veil` provide attached loops. Use `BUFF_AURA` and select the host with `fitActor`.
- A Besprited source takes `animationCardKey` and an exact case-sensitive `tag`. A private transparent, pixel-corrected PNG takes `pngUrl`, `columns`, `rows` and optional `frameCount` in row-major order. Remove the matte and restore the source grid before import. Preserve the palette of colored sheets with a white tint. Reserve tint ramps for monochrome masks.

### Tiny fragments and Krea 2

Choose by the **longest painted side of the finished pose**. These are defaults for drawing, independent of guide size, cell padding and screen zoom.

- **4–8 px motifs**. Prefer guided Krea 2 for a distinctive first pose. Give a shard two planes or a petal a hooked tip. Compare the batch at 1× and pick one silhouette that still reads in motion. A 7 px projectile can have a 7×4 px body with a bright leading face and a dark underside. If it vanishes against the board, redraw the body with a thicker cluster and stronger contrast. Keep the pixel pitch fixed.
- **1–3 px accents**. Hand-place the pixels in `run_workspace_python` or Aseprite. For a two-pixel spark, put a cool pixel behind a bright tip. Skip generation unless the user wants a generator study.
- **Decay cels**. Draw these by hand even when Krea supplied the key pose. Keep the lit edge and pivot as the shape breaks up. Try a 6×6 shard → 3×3 chip → 1×1 glint in equal 8×8 cells. Keep pitch constant. A batch gives alternative key poses, so animating its entries in order will make the light and contour jump.

Use `referenceSheet: "combat_fragments"` as in the clip example above. Its four three-cel tags are `sun_chip` (hot diagonal), `frost_spall` (cold facet), `mint_cross` (healing) and `ink_petal` (violet curl). Each holds a steady pivot inside an 8×8 cell. Maximum painted extents step through 5, 3 and 1 px. Choose a single tag for `fragment`. A pin, offset bevel and one dark edge often read better than a detailed miniature. Keep single-pixel features opaque and gutters fully transparent.

**One new mark → 128×128 canvas → 8×8 cell.** Use `particleSize` with the Krea presets. The final s8 LoRA spends an 8×8 block on each native pixel. The full field is 16×16. An 8×8 silhouette leaves four native pixels of air on each side when centered. For a 5×5 glint set `particleSize: 5` on the **same** canvas. This number caps the painted width and height. The output cell stays 8×8, so its Shuriken width stays 0.16 at 50 PPU.

1. In `run_workspace_python` draw a simple guide at 1×. Both PNG dimensions, including transparent padding, must be ≤ `particleSize`. Trim empty borders with `guide.crop(guide.getchannel("A").getbbox())` on a visible guide. If its ink is still too big, redraw it. Allow a pixel or two for the model to add an edge. Try a 3×3 cross for a 5×5 glint or a 4×5 hook for a 6×6 chip. The service supplies the 128×128 canvas and 8×8 output tile. Start a fresh file for each revision.

```python
from pathlib import Path
from PIL import Image
rows = ["....11", "...112", "..1122", ".1112.", ".112..", "11...."]
ink = {".": (0, 0, 0, 0), "1": (128, 222, 237, 255), "2": (55, 104, 155, 255)}
guide = Image.new("RGBA", (6, 6))
guide.putdata([ink[c] for row in rows for c in row])
with Path("/workspace/artifacts/spall-01.png").open("xb") as f:
    guide.save(f, "PNG")
```

2. Call `run_comfy_workflow` with the guide. The service centers it, keys the matching matte and supplies exact 8× blocks. Use highlighter green with `#aaff00` for pink or violet subjects. For a text-only study switch to `krea2-pixel` and omit `images`. At 128×128 text alone can yield a completely blank matte.

```json
{
  "preset": "krea2-pixel-ref",
  "particleSize": 8, "width": 128, "height": 128,
  "images": {"ref0": "/workspace/artifacts/spall-01.png"},
  "prompt": "Spellsource pixel art, drawn 128x128 px at 8x scale, of a 6x6-pixel shard of glacier ice tipped to the right. A white glint in its upper left face and a sapphire shadow on the right. Centered on a solid fuchsia background.",
  "backgroundHex": "#ff00ff", "batchSize": 3, "seed": 281
}
```

3. Read the strip left to right against `particles`. Each panel shows the 16×16 field at 8×. Compare `inkPx`, lit pixels, color count and the small silhouette. Reject specks, halos and noisy ramps. Pick one clear glint. Use `status: "fit"` for a centered private 8×8 PNG. For `redraw`, open the full draft from `workspacePath` and redraw at 1× or revise the guide. For `empty`, change the guide, prompt or seed. The service issues no badge or clip for a rejected mark.
4. For a motion test pass the selected `pngUrl` to `build_spell_vfx` in `clips: [{"role":"fragment","pngUrl":"<fit pngUrl>","columns":1,"rows":1}]` with `previewOnly: true`. For an editable version read the selected `workspacePath` with Pillow and save a new file under `/workspace/artifacts/`. Keep colored art white-tinted. Pack the key pose and two hand-drawn decay cels left to right in `chips.png` (three 8×8 cells at 12 FPS).

```sh
spellsource-vfx build --name chip --category IMPACT --clip fragment=chips.png --grid 3x1 --frame-count 3 --out chip.json
spellsource-vfx lint chip.json --max-ink chips=8x8
```

### Judge the splash independently

Choose a drawing for each recipient using both `width_px` and `height_px`. Inspect the torso, face and weapon at the contact tick, then two ticks later. Read [the catalogue studies](catalogue-casts.md) for six separately drawn sizes, multi-missile flight timing, reaction impulses and the [splash check](splash_review.py). The maximum bounding box of a whole volley can be much wider than any individual hit.

### Present a cast

For a project or catalogue turn, call `build_spell_vfx` with `previewOnly: true` and [a battlefieldStudy](preview-inputs.md). A normal attack needs only the position and attacking card key. A spell or hero power also needs the checked `hierarchyPath` and `hierarchySha256`. Chat embeds the Unity player. Keep sandbox review files private.

For a project spell, a preview without `battlefieldStudy` shows the close-up animation and filmstrip. After [attaching the reviewed effect](luau-playbook.md#validate-render-then-decide), the revision holds the playable `art.particleHierarchyJson` with inline textures and scripts. Never assign a preview image as spell art.

For standalone comparison tabs, give each copy a distinct filename such as `Chaos-bolts.webp`. Only use letters, numbers, periods, underscores and hyphens. A space or `%20` can cause a missing tab.

For a standalone study only, use ordinary Markdown links together in one reply. For example, `[Animation](/workspace/artifacts/vfx/recall/review/effect-preview.webp) · [Filmstrip](/workspace/artifacts/vfx/recall/review/effect-filmstrip.png)`. Substitute actual paths. Add a source ZIP only on request. Chat groups these files into one player. A single row named `*-strip.png` with 8×8 cels plays at 12 FPS. Use an animated WebP, GIF or APNG for other timings.

**Show the actual selection.** The generator strip shows the original candidates. If you redrew one, make the change visible. For hand-placed pixels or an edited sequence, save a separate zoomed strip with Pillow's `Image.Resampling.NEAREST` at a whole-number scale that fits in chat. Check the file with `inspectPng`. This check is visible to the agent alone. Include the preview and a link to the native sheet in your reply, using the actual files you made.

```md
![Shard, chip and glint at 12×](/workspace/artifacts/chips-preview.png)
[Native sprite sheet](/workspace/artifacts/chips.png)
```

### Time and motion

`MissileFiredHandler` resolves Cast, Missile and Hit. At the standard 150 px lane, the one-second starter flashes at 0 ms, launches at 83, contacts at 583 and clears at 1000. Actual travel depends on distance. Budget at least 600 ms. Judge the leading edge with the wake hidden. The September Blue Fireball reference in `Assets/Prefabs/Missiles` has about 146 painted pixels in a 21×11 horizontal pose. A needle can be slimmer. Put the hot edge forward and taper the rear into a short world-space wake. Let rising smoke and falling chips separate by gravity. Open negative space through the strike within two ticks.

For a rotating head draw five equal clips facing right, 22.5°, 45°, 67.5° and up. Use a common pivot. Two poses per heading fit a 2×5 PNG or one ten-cel tag. Set `directional: true` on the head or use `--clip head=bolt.png --grid 2x5 --directional-head`. `Quadrant5` follows the tangent and mirrors the angles. The card loops the first heading. Both plain clips and directional heads advance along the curve at 60 Hz. Each cel spans five motion samples. Keep the head moving on the intervening samples and snap the rendered position to the 50 PPU grid.

## Iterate in the sandbox

Keep one folder per VFX study under `/workspace/artifacts/vfx/`. Use `sys.executable` for Python children that import Pillow or `spellsource_art_mcp`. The system Python, Gradle tools and Besprited daemon keep their usual environments. The VFX command selects its own interpreter.

For nested Aseprite files, use `read_aseprite` and `write_aseprite` from `spellsource_art_mcp.aseprite_codec` in Python. For a live Besprited edit, first save any open work. Copy the cel to a unique, unused filename directly under `/workspace/artifacts/` using exclusive creation (`open("xb")`). The Besprited bridge resolves the basename there. Open, edit and save that copy. Check its dimensions, tags and durations before importing it into the study. Never open a nested path by assuming that its directory survives the handoff. Use a separate `--clip` build to change tile size or timing.

Build once and export the generated drawings. In Aseprite or Besprited, edit only the strips that need changes. Keep canvas, pivot, cel count, order and 12 FPS timing (83 or 84 ms, totaling 1000 ms per 12 cels). Rebuild with identical inputs and `--use-cels`. A supplied clip stays in its own source document. Use `--clip` to change timing or replace an entire layer.

```sh
spellsource-vfx build --name Ember --export-cels art/ember --out before.json
# Edit art/ember/pixel_head.aseprite or pixel_cinder.aseprite.
spellsource-vfx build --name Ember --use-cels art/ember --out after.json
spellsource-vfx render after.json --compare before.json --frames 12 --review --out-dir review
spellsource-vfx lint after.json --max-ink pixel_cinder=5x5 --metrics review/after-metrics.json
```

Use the sandbox to batch-check the **same saved effect** on all six hosts. `--target` changes the review scene. `--fit-actor` changes generated drawings and motion at build time. For the projectile starter, Eye and Bogling use a split flash with short travel, Cat and Dryad use an open strike, and larger actors get the full plume. The head stays at the same pitch throughout. A fitted hierarchy stays fixed when saved. Use separate builds only when authoring host-specific variants. The fixture sizes are Floating Eye 15×15, Bogling 22×23, Cat 21×32, Dryad 28×40, Dreadnaught 43×59 and Tank Demon 54×75.

```sh
for host in 'Floating Eye' Bogling Cat Dryad Dreadnaught 'Tank Demon'
do
  dir="review/$host"
  spellsource-vfx render after.json --target "$host" --name spell --frames 12 --out-dir "$dir" --review || exit 1
  spellsource-vfx lint after.json --metrics "$dir/spell-metrics.json" > "$dir/lint.json" || echo "Review $host"
done
```

Read each report. Scrub the HTML viewer and watch the animated WebP. Compare with the approved battlefield via `inspect_project_and_catalogue({includeApprovedStatusReference: true, includeAnalytics: false})`. For a local PNG use `--reference-board`. Check `minHeadPixels`, `peakHeadPixels` and each flight frame's `headPixels` for sudden thinning. Aim for at least three readable flight poses and no missing head. Check `clippedFrames` and a clean `afterEndOccupiedPixels = 0`. Watch a loop across refresh and removal. A good loop has no empty frames, a clean seam and no residue. Inspect the eyes even when the coverage score is low.

## Status contours and attachment

For statuses use one attached `OngoingStatus` hierarchy per host, reconcile refreshes and clear on removal, death or recycling. A shell is one registered sprite. Avoid showering the actor with copies. Place a bright glint outside the ink and stagger the opposite glint by half a cycle.

For silhouette-bound Web or cloth, the Unity compositor reads `art.statusVisualJson` separately. Keep front strands below the eyes, route back strands behind the weapon, and use actual flank anchors. The Web preset starts with exact ink, a one-pixel bridge limit, 2–5 anchors by tier, one knot and a clear upper 45%. Its mean front alpha over ink is budgeted at 0.10 and opaque ink coverage at 0.05. Let contours yield to Divine Shield and Deflect. Check playable outlines and the pedestal in the live scene. The optional Luau companion can draw into the status buffers with a declarative fallback. Keep repeating poses in cels, emitter physics in the hierarchy and geometry-dependent drawing in the compositor. The particle filmstrip alone cannot verify that stack.

Preview a project aura with `effectCategory: "BUFF_AURA"` and `previewOnly: true` on a host, without `battlefieldStudy`. Supply the study's `hierarchyPath` and `hierarchySha256` or a complete in-memory `hierarchySpecOverride`. Keep the source cels and evidence beside the reviewed JSON. See [the companion workflow](luau-playbook.md#draw-a-status-on-the-actor-mask) for a static silhouette drawing.

## Scripted choreography with Luau API 3

Use [the Luau playbook](luau-playbook.md) for runnable presets, source editing, probe coverage, WebGL comparison and the save path.

Start with [Classic Arc](classic-arc.luau) to match the existing missile on the reference lane. To experiment, move the two cubic controls and compare against the same hierarchy without a plan. For a status, [Rim Light](rim-light.luau) places two [seven-pixel glints](glint-cels.luau) outside the projected body. Build it with `--category STATUS_AURA --sheet status_enchanted_aura.aseprite --fit-actor Dryad --plan rim-light.luau --procedural Glint:7x7x5=glint-cels.luau`.

Use the hierarchy for sprite sheets, sorting, lifetime and physics. Paint the head, fragments and impact shapes in Besprited or Aseprite. Use Luau to decide **where and when** the pieces play. For example, [Ember Recall](ember-recall.luau) staggers a volley by one cel per target and sends a single [tiny ember](ember-cels.luau) home beneath the impact. The returning spark has no contact. The target reacts just once.

[Build and compare Ember Recall with an unscripted control](luau-playbook.md#read-a-real-comparison) to check timing, coverage and recoil.

In `build_spell_vfx`, pass the result as `hierarchySpecOverride` or use `luauScript` with `apiVersion: 3`, `source` and optional `proceduralSprites`. Include source so the web compiler can validate each hook and produce portable bytecode. Confirm `playback` is `plan` and `scriptApi` is 3. A diagram or `not_evaluated` result cannot verify choreography. Read the Unity preview's `planHooks` bit mask, `contacts`, `cues` (tick, ms, slot and delivery), `motionFps` and `celFps`. The reference actors are static. Check actual animation tags in a recorded cast. One frame of travel at 60 Hz is 1/60 s. Five samples are one cel. Check that the contact lands as the head disappears and the last frame is clean.

Return a table of functions receiving `(ctx, p)`. Each function prepares a schedule once. Keep it self-contained. Time arguments are **integer cel ticks**. Unity evaluates curves between those ticks.

| Hook | Context |
| --- | --- |
| `plan_cast` (1) | Source is known. Targets are still empty. Put the anticipation here. |
| `plan_launch` (2) | One call for the whole ordered `ctx.targets` array, including repeated actors. Use `ctx.release_tick` for a shared launch. It is zero after a separate cast. |
| `plan_reaction` (4) | Planned once per contact. Only the contacted actor is in `ctx.targets[1]`. Times are relative to contact. `ctx.value` is the host's snapshot. |
| `plan_status` (8) | The host is `ctx.targets[1]`. Use clips, bursts, offsets and tags within the ambient loop. |

Coordinates are art pixels in the camera plane, +Y up. `ctx.source.cast` is the origin. For a body hit use `actor.torso`. For a stat change use the [rendered badge or tray socket](luau-playbook.md#animate-a-card-or-stat). Pass the chosen point directly as the endpoint to retain the target occurrence's slot. Use a plain `{x = 12, y = 5}` for an unbound point. The context includes `fps` (12), `ppu` (50), `speed` in world units per second, `bend`, `lift`, `seed` and `spell_card_id`.

- `p:flight("Missile", start, control1, control2, finish, tick, ticks)` plays the authored branch on a cubic curve. Allow at least three cels. A named sprite strip can replace `"Missile"` and take a final emitter name for the wake. Draw that strip facing right.
- For scene casts use [battlefield points, recorded turns and examples](battlefield-casts.md). The hand holding a spell is `hand`. The card zone is `owner_hand`. Aim secondary deliveries independently at `hero`, `opposing_hero`, `lun`, `graveyard` or `destination`. A sky fall can start above `crown`, a shock at `feet`, a release at `drop`.
- `p:strand("#edeaff",from,to,start,grow,hold,retract,sagPx)` returns arrival. Use up to 16 strands per plan. `p:conceal(actor,tick,ticks)` hides a resolved target under replacement ink and restores it on cleanup. Both are launch-only.
- `p:contact(actor, flightOrTick)` returns the contact tick. It marks presentation only. Each target occurrence may have one. Use `p:cue("Hit", actor.torso, tick)` for the actual burst and `p:cue("Cast", ctx.source.cast, 0)` for the flash.
- `p:tag(actor, name, tick)`, `p:clip(name, point, tick)` and `p:burst(emitter, point, tick, count)` schedule actor animation, a one-shot strip and a named Shuriken emission. Emitter names must be unique in the hierarchy.
- `p:offset(actor, {x = 2, y = 0}, tick, ticks)` kicks the ink two pixels and eases it back to rest. Keep small actors to one pixel.

Keep each plan within six seconds including tails, 128 tracks across hooks, 16 flights and 512 explicit burst particles. Status plans and reactions cannot schedule more flights or contacts.

## Sandboxed Luau VFX, Feel & Procedural 50-PPU Art (`luauScript`, ABI v2)

Pass `luauScript` to `build_spell_vfx` to drive conditional actor reactions, Feel/DOTween micro-animations, dynamic outlines, temporary status overlays, and procedural 50-PPU pixel-art cels. `build_spell_vfx` compiles Luau to portable bytecode (`bytecodeB64`) and dry-runs it in the sandboxed VM (2 MiB heap, 50k instruction budget, deterministic PCG32 `rng.*`) so WebGL, iOS, and Linux players execute it identically with zero JIT.

### 1. Choreography hooks (`cast`, `flight_tick`, `impact`, `on_event`)

Return a phase table `{ cast = fn, flight_tick = fn, impact = fn }` or `{ on_event = fn }`. Each hook receives `(evt, fx)`:
- `evt`: `{ phase, tick, progress, seed, damage, target_index, target_count, spell_card_id, source, target }` where `evt.source` and `evt.target` provide `{ entity_id, card_id, hero_class, is_hero, is_friendly, attack, hp, max_hp, width_px, height_px }`.
- `fx` commands (`slot` is `"source"`, `"target"`, `"board"`, or `"missile"`; all positional movements snap strictly to the **50-PPU integer pixel grid**):
  - `fx.play_anim(slot, tag_name [, loop_bool, delay_ms])` — plays a named Aseprite frame tag on the actor's `AsepriteSpriteAnimator` (e.g. hero-specific `"DodgeShoe"` vs fallback `"Hit"`; non-death one-shot tags automatically return to `"Idle"`).
  - `fx.play_clip(slot, clip_name [, fps, scale, offset_x_px, offset_y_px, delay_ms])` — spawns a one-shot 50-PPU animated sprite clip (procedural or inline) over the actor.
  - `fx.punch_scale(slot, sx, sy, duration_sec [, vibrato, elasticity, delay_ms])` — Feel/DOTween squash-and-stretch impulse.
  - `fx.shake_px(slot, amp_x_px, amp_y_px, duration_sec [, freq_hz, delay_ms])` — 50-PPU integer-pixel-quantized hit shake.
  - `fx.move_arc_px(slot, dx_px, dy_px, arc_height_px, duration_sec [, ease_name, return_to_origin, delay_ms])` — 50-PPU pixel-snapped parabolic hop, dodge, or recoil (`"linear"`, `"in_quad"`, `"out_quad"`, `"in_out_quad"`, `"out_back"`, `"out_elastic"`, `"out_bounce"`).
  - `fx.flash_color(slot, "#RRGGBBAA", duration_sec [, intensity, delay_ms])` — sprite hit-flash tint pulse.
  - `fx.set_outline(slot, "#RRGGBBAA", duration_sec [, pulse_hz, delay_ms])` — dynamic 1-px `SpriteOutline` rim highlight/pulse.
  - `fx.shockwave(slot, radius_scale, duration_sec [, "#RRGGBBAA", delay_ms])` — triggers `PixelDistortionShockwave` ring at the actor's torso anchor.
  - `fx.burst_particles(slot, count [, node_name, delay_ms])` — emits particles from a child `ParticleSystem`.
  - `fx.apply_status(slot, preset_or_json, duration_sec [, "#RRGGBBAA", delay_ms])` — composites a temporary 50-PPU `ActorStatusCompositor` overlay (`"status_web"`, `"status_frost"`, `"status_burn"`, `"status_cloth"`, or `StatusVisualSpec` JSON).
  - `fx.camera_shake_px(amp_px, duration_sec [, freq_hz, delay_ms])` — pixel-quantized board/camera shake.

```lua
return {
  cast = function(evt, fx)
    fx.play_anim("source", "Cast", false)
    fx.punch_scale("source", -0.10, 0.14, 0.20)
  end,
  impact = function(evt, fx)
    if evt.target.is_hero and evt.target.card_id == "hero_target_special" then
      fx.play_anim("target", "DodgeShoe", false)
      fx.move_arc_px("target", 6, 0, 4, 0.28, "out_back", true)
      fx.set_outline("target", "#ffd84dff", 0.40, 8.0)
    else
      fx.play_anim("target", "Hit", false)
      fx.flash_color("target", "#ff5252ff", 0.16, 0.85)
      fx.shake_px("target", 3, 1, 0.22, 20)
      fx.shockwave("target", 1.25, 0.35)
    end
  end,
}
```

### 2. Procedural 50-PPU sprite strips (`luauScript.proceduralSprites`)

Each entry `{ name, width, height, frameCount, seed, source }` runs `function(frame_idx, frame_count)` across `"back"`, `"front"`, and `"contour"` working layers (composited `back -> front -> contour`) and registers `{name}_0 .. {name}_{N-1}` at 50 PPU with `FilterMode.Point`:
- Primitives: `canvas.pset`, `canvas.pget`, `canvas.clear`, `canvas.line` (Bresenham + dashes), `canvas.bow` (integer catenary), `canvas.rect`, `canvas.circle` (midpoint integer circle), `canvas.ellipse`, `canvas.ring`, `canvas.dither` (2×2 / 4×4 Bayer), `canvas.outline_layer(src, dst, r, g, b, a, 4|8)` (1-px hard pixel-art contour), `canvas.remap_palette`, `ease.eval(name, t)`, and deterministic `rng.int` / `rng.float` / `rng.chance`.
