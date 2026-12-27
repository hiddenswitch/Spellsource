# Spellsource VFX at 50 PPU and 10 FPS

Choose the gesture that identifies the spell in a single frame. A cut should split along a diagonal. A nova should spread along the ground. An enchantment can be a single slow glint traveling around the silhouette. Remove any layer that competes with that gesture.

## Measure before editing

Work in the code sandbox. Save the preview's `particleHierarchySpec` as `effect.json`, use a card with `art.particleHierarchyJson`, or start with the [playable two-layer example](particle-hierarchy-spec.json). `spellsource-vfx lint` reads all three. It emits JSON and exits 1 for findings. `validate` checks hierarchy invariants. A valid hierarchy can still have incorrect pitch.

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
spellsource-vfx render corrected.json --name check --target Cat --frames 11 --out-dir review --review
spellsource-vfx lint corrected.json --metrics review/check-metrics.json
```

Repair handles inline PPU and constant particle widths with a known uniform scale. It refuses to overwrite a file. Review any remaining findings. Nonuniform transforms, size curves, external sprites and rotations need inspection. A source already painted in doubled blocks can pass the math check. Inspect the source and a screenshot at intended display size. `oversized_effect` and `undersized_effect` describe a broad 0.4–1.6× actor footprint guideline. **Never change pitch to silence a footprint warning.**

## Compose one effect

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

Open [combat_fragments.aseprite](../assets/combat_fragments.aseprite). Its four three-cel tags are `sun_chip` (hot diagonal), `frost_spall` (cold facet), `mint_cross` (healing) and `ink_petal` (violet curl). Each holds a steady pivot inside an 8×8 cell. Maximum painted extents step through 5, 3 and 1 px. Choose a single tag for `fragment`. A pin, offset bevel and one dark edge often read better than a detailed miniature. Keep single-pixel features opaque and gutters fully transparent.

For an optional concept pass, use [Krea 2 reference mode](comfyui-recipes.md) at the trained 192×192 bucket. Prepare a 24×24 guide enlarged 8× with nearest sampling. Ask for three rows of three isolated spell fragments, one family per row, a shrinking silhouette from left to right, flat background, no text or grid lines. This is experimental. Inspect the restored 24×24 grid, select one row and redraw any ambiguous pixels at 1× in Besprited. Register each pose by hand. Save the row as a 100 ms tag or a 24×8 RGBA PNG. Keep only crisp, coherent candidates.

```sh
spellsource-vfx build --name chip --category IMPACT --clip fragment=chips.png --grid 3x1 --frame-count 3 --out chip.json
spellsource-vfx lint chip.json --max-ink chips=5x5
```

### Time and motion

`MissileFiredHandler` resolves Cast, Missile and Hit. At the standard 150 px lane, the one-second starter flashes at 0 ms, launches at 100, contacts at 600 and clears at 1000. Actual travel depends on distance. Budget at least 600 ms. Judge the leading edge with the wake hidden. The September Blue Fireball reference in `Assets/Prefabs/Missiles` has about 146 painted pixels in a 21×11 horizontal pose. A needle can be slimmer. Put the hot edge forward and taper the rear into a short world-space wake. Let rising smoke and falling chips separate by gravity. Open negative space through the strike within two ticks.

For a rotating head draw five equal clips facing right, 22.5°, 45°, 67.5° and up. Use a common pivot. Two poses per heading fit a 2×5 PNG or one ten-cel tag. Set `directional: true` on the head or use `--clip head=bolt.png --grid 2x5 --directional-head`. `Quadrant5` follows the tangent and mirrors the angles. The card loops the first heading. A plain right-facing clip retains stepped movement. Keep cels on 100 ms ticks.

## Iterate in the sandbox

Build once and export the generated drawings. In Aseprite or Besprited, edit only the strips that need changes. Keep canvas, pivot, cel count, order and 100 ms duration. Rebuild with identical inputs and `--use-cels`. A supplied clip stays in its own source document. Use `--clip` to change timing or replace an entire layer.

```sh
spellsource-vfx build --name Ember --export-cels art/ember --out before.json
# Edit art/ember/pixel_head.aseprite or pixel_cinder.aseprite.
spellsource-vfx build --name Ember --use-cels art/ember --out after.json
spellsource-vfx render after.json --compare before.json --frames 11 --review --out-dir review
spellsource-vfx lint after.json --max-ink pixel_cinder=5x5 --metrics review/after-metrics.json
```

Use the sandbox to batch-check the **same saved effect** on all six hosts. `--target` changes the review scene. `--fit-actor` changes generated drawings and motion at build time. For the projectile starter, Eye and Bogling use a split flash with short travel, Cat and Dryad use an open strike, and larger actors get the full plume. The head stays at the same pitch throughout. A fitted hierarchy stays fixed when saved. Use separate builds only when authoring host-specific variants. The fixture sizes are Floating Eye 15×15, Bogling 22×23, Cat 21×32, Dryad 28×40, Dreadnaught 43×59 and Tank Demon 54×75.

```sh
for host in 'Floating Eye' Bogling Cat Dryad Dreadnaught 'Tank Demon'
do
  dir="review/$host"
  spellsource-vfx render after.json --target "$host" --name spell --frames 11 --out-dir "$dir" --review || exit 1
  spellsource-vfx lint after.json --metrics "$dir/spell-metrics.json" > "$dir/lint.json" || echo "Review $host"
done
```

Read each report. Scrub the HTML viewer and watch the animated WebP. Use `--reference-board` with the [approved battlefield capture](../assets/approved-status-board.png). Check `minHeadPixels`, `peakHeadPixels` and each flight frame's `headPixels` for sudden thinning. Aim for at least three readable flight poses and no missing head. Check `clippedFrames` and a clean `afterEndOccupiedPixels = 0`. Watch a loop across refresh and removal. A good loop has no empty frames, a clean seam and no residue. Inspect the eyes even when the coverage score is low.

## Status contours and attachment

For statuses use one attached `OngoingStatus` hierarchy per host, reconcile refreshes and clear on removal, death or recycling. A shell is one registered sprite. Avoid showering the actor with copies. Place a bright glint outside the ink and stagger the opposite glint by half a cycle.

For silhouette-bound Web or cloth, the Unity compositor reads `art.statusVisualJson` separately. Keep front strands below the eyes, route back strands behind the weapon, and use actual flank anchors. The Web preset starts with exact ink, a one-pixel bridge limit, 2–5 anchors by tier, one knot and a clear upper 45%. Its mean front alpha over ink is budgeted at 0.10 and opaque ink coverage at 0.05. Let contours yield to Divine Shield and Deflect. Check playable outlines and the pedestal in the live scene. The optional Luau companion can draw into the status buffers with a declarative fallback. Keep repeating poses in cels, emitter physics in the hierarchy and geometry-dependent drawing in the compositor. The particle filmstrip alone cannot verify that stack.

After review, pass the exact chosen spec as `hierarchySpecOverride` with `previewOnly: false` to attach it. Keep the source cels and evidence beside the reviewed JSON.
