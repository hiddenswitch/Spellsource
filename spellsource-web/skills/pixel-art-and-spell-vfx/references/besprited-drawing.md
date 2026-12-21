# Drawing from references in Besprited

## Decide what to keep

Inspect the supplied image and the current sprite together. For an earlier Workshop image, use `search_workshop_artifacts` and then `read_workshop_artifact` with its message, tool call and artifact IDs and `includeImage: true`. A badge alone can identify different images in different conversations.

Pick the cues that make this subject recognizable at card size. For a brass owl on books, the ear tufts, paired eyes and stepped book spines might matter more than individual feathers. Use the reference for pose and proportions, the existing card for pixel pitch, palette and outline, and the designer’s request to decide what may change.

Preserve a clean master. Inspect the editable source for dimensions, visible groups, masks, slices, pivot, palette and frame timing. Use a gameplay capture for framing and occlusion. Measure a matching sprite’s bounds, proportions, outline and smallest readable feature. Check another pose for costume or a real object for construction. Mark boxes and anchors such as soles and grips before drawing.

## Draw and diagnose

- For a new sprite, use Derek Yu’s [Pixel Art Tutorial: Basics](https://www.derekyu.com/makegames/pixelart.html). Choose the [small sprite approach](https://www.derekyu.com/makegames/pixelart.html#small_sprite) when every pixel counts. Block in a readable silhouette and separate touching shapes with gaps or contrasting values. On [larger sprites](https://www.derekyu.com/makegames/pixelart.html#big_sprite), sketch the pose, then [clean the contour](https://www.derekyu.com/makegames/pixelart.html#jaggies). Follow the length of each stair step around a curve and fix abrupt bumps.
- For a correction, use Yu’s [Pixel Art: Common Mistakes](https://www.derekyu.com/makegames/pixelart2.html). If details disappear, merge near-identical shades and increase contrast at the focal point. If the form looks inflated, replace concentric shading with light and shadow on distinct planes. If the pose looks stiff, try offsetting a shoulder or widening a thin limb enough to show its shadow.
- For Spellsource’s standard sprites, keep the one-pixel `#21215c` perimeter, three-tone ramps, top-left light and binary alpha. Preserve intentional single-pixel details such as eye bars. Check the result at actual display size as well as editor zoom.

## Work on the native grid

Use a hard [1x1 pencil](https://www.aseprite.org/docs/pencil/) with opaque ink or a clean erase. Lay straight rails, ropes and chalk with the line tool and block footprints with rectangles when working by hand. In live MCP, express those marks as individual source pixels in a paint batch. Zoom in by an integer with nearest-neighbor sampling to trim doubled corners, then return to 1x to catch stray highlights that look like holes. For receding edges, see [2:1 dimetric construction](besprited-dimetric.md).

Block large closed shapes with flat color. Read back the silhouette, then sample opaque source colors by material, keeping the reference hue shifts. Shade connected planes before adding accents. Try one pass per material. In styles with selective outlines, lighten exposed edges and keep the darkest ink for contact and overlap. Leave deliberate 2x2 masses intact. Global erosion can cost a finger or shift an eye.

For tiny features, plan one source pixel per character. Here the shoulder gradually shortens its runs. The post has lit, body and shaded columns and a single row of wire. Map H/M/S to highlight, midtone and shadow. Leave dots untouched.

```text
Shoulder    Post
....SSSS    ...HH...
..SS....    ..HMMS..
.S......    ..HMMS..
S.......    SSHMMSSS
S.......    ..HMMS..
```

## Six-step grounded generation + sandbox Besprited `8x` loop

When turning a visual brief into finished sprite or animation art (or fixing a generated variation), follow Dinky Diner's distilled Derek Yu + `8x` vision workflow:

1. **Ground with reference art (`search_reference_art` or `autoGroundReference: true`)**:
   - Retrieve real-world open-licensed substance references (Wikimedia Commons / Openverse) plus canonical Spellsource pixel-art style references so the generator and your own vision passes lock onto accurate silhouette proportions, anatomy, and material construction.
2. **Generate starting pixel art (`generate_card_art_variations`)**:
   - Condition on the retrieved reference (`autoGroundReference: true` or `referenceUrl`). Treat the best generated badge (e.g. `"A1"`) as a fast block-in starting point—not final shippable art until audited at `8x`.
3. **Import into a sandbox `.aseprite` file with zero token burn + start Besprited backend + connect browser widget**:
   - Call `edit_aseprite_asset` once with `operation: "besprited_open"` and `opArguments: { source: "A1", layerPreset: "derek_yu", connectWidget: true }` (add `gridCols`, `gridRows`, `frameDurationMs` when slicing an animation sheet).
   - Server-side binary conversion writes `/workspace/artifacts/<cardKey>.aseprite` into the code execution sandbox with five Derek Yu layers (`"Generated base"`, `"Fill"`, `"Shading"`, `"Outline"`, and hidden `"Notes"` + 50-PPU foot pivot slice), starts `besprited-document-server` for that file, and connects the live `BespritedSharedWidget` in the browser chat (`besprited_connect_widget`).
4. **Inspect at `8x` nearest-neighbor scale (`besprited_capture_region`)**:
   - Vision models cannot reliably count 1px jaggies or doubled corners on a raw `64x64` PNG. `besprited_capture_region` defaults to `zoom: 8` (`512x512` crisp nearest-neighbor pixels for a `64x64` sprite) while keeping all `(x, y)` coordinates on the native `1x` pixel grid!
   - Pair `besprited_capture_region` (`zoom: 8`) with `besprited_list_layers`, `besprited_audit_outlines` (automatically flags `2x2` solid corner blocks, unintended 1px pinholes, and isolated stray pixels!), `besprited_inspect_fills`, and `besprited_probe_pixels`.
5. **Apply Derek Yu refinement passes (`besprited_preview_patch` -> `besprited_paint({ previewId })`)**:
   - **Pass A — Lineart & Silhouette Cleanup (`Outline` / `Generated base`)**:
     - Trim `2x2` L-corners so curves progress smoothly (`4 -> 2 -> 1 -> 1 -> 2 -> 4` run lengths, never `3 -> 1 -> 3` jaggies).
     - Separate touching limbs, weapons, or props from the torso using a 1px negative-space gap or clear value jump.
     - Keep `#21215c` (`[33, 33, 92, 255]`) on the outer 1px silhouette and use selective outlining (`sel-out` — darker material shadow rather than heavy dark ink) along interior seams.
   - **Pass B — Value Clustering & Top-Left Plane Shading (`Fill` / `Shading`)**:
     - Generated art often scatters 8–15 noisy micro-shades or concentric "pillow shading." Merge noisy shades into deliberate **3-step ramps** (highlight, midtone, shadow) per material, lit consistently from the **top-left**.
     - Re-establish crisp 1–2px focal landmarks (pupil-less `1x2` vertical eye bars, weapon edge glints, buckle/gem speculars).
   - **Pass C — Multi-Frame Animation (`besprited_structure` + `besprited_copy_region`)**:
     - Keep every frame on the **fixed full canvas** (never tight-crop individual frames, which causes pivot/anchor drift!).
     - Use `besprited_structure` (`kind: "insert-frame"` or `"duplicate-frame"`, `duration: 100`) and `besprited_copy_region` to carry invariant torso/prop masses across frames while animating follow-through and sub-pixel color shifts.
6. **Preview at `8x`, Commit Atomically, and Save**:
   - Always preview non-trivial pixel batches with `besprited_preview_patch` first: inspect the `8x` `BEFORE | AFTER | DIFF` sheet and verify `changedPixelCount` and `changedBounds`.
   - Commit the verified preview with `besprited_paint` (`opArguments: { previewId }`) so both the sandbox `.aseprite` file and the designer's live browser widget update in real time. Revert any misstep immediately with `besprited_undo`, and persist checkpoints with `besprited_save`.

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_brass_owl",
    "operation": "besprited_open",
    "opArguments": {
      "source": "A1",
      "layerPreset": "derek_yu",
      "connectWidget": true
    }
  }
}
```

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_brass_owl",
    "operation": "besprited_capture_region",
    "opArguments": { "zoom": 8 }
  }
}
```

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_brass_owl",
    "operation": "besprited_audit_outlines",
    "opArguments": { "targetLayer": "Generated base", "zoom": 8 }
  }
}
```

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_brass_owl",
    "operation": "besprited_preview_patch",
    "opArguments": {
      "layerPath": "Outline",
      "pixels": [
        { "x": 14, "y": 9, "rgba": [33, 33, 92, 255] },
        { "x": 15, "y": 9, "rgba": [0, 0, 0, 0] }
      ]
    }
  }
}
```

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_brass_owl",
    "operation": "besprited_paint",
    "opArguments": { "previewId": "<previewId-from-besprited_preview_patch>" }
  }
}
```

## Legacy live viewport fallback

Use the signed MCP connection for the target project with its artwork open in Besprited. The examples below are `tools/call` parameters. With a single open document, start with a capture.

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {"cardKey": "active", "operation": "besprited_capture", "opArguments": {}}
}
```

Read the returned PNG and `structuredContent.asset`. For subsequent calls, pin that asset in `opArguments.asset` if several editors are open. If the target is ambiguous, resolve it before painting. For feedback alone, describe the specific pixels you would change and stop here.

For an approved edit, choose coordinates in the source cel, independent of viewport zoom. This example adds a short glint at the upper left of a brass shape. Adapt the coordinates, colors, frame and layer to the inspected document.

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "active",
    "operation": "besprited_paint",
    "opArguments": {
      "frame": 0, "layer": 0,
      "pixels": [
        {"x": 8, "y": 6, "rgba": [255, 230, 153, 255]},
        {"x": 9, "y": 6, "rgba": [255, 230, 153, 255]},
        {"x": 8, "y": 7, "rgba": [213, 155, 64, 255]}
      ]
    }
  }
}
```

Frame and layer indices start at zero. A batch takes 1–4,096 in-bounds pixels and saves one undoable change. Compare the returned viewport and revision with the capture. If the editor times out, reopen and capture before attempting another write. Apply a saved effect sheet or publish and assign a sprite only when the designer requests that step.

## Diagnose a mismatch before repainting

- **Chunky details.** Separate world size, source dimensions and physical screen pixels per source pixel. Measure the latter at the intended resolution and device pixel ratio. At a pitch of 3, a two-pixel seam spans six screen pixels. If the footprint fits, redraw the seam, wire or brow at 1x1. Replace heavy inner bands with material shadow and check alpha against light and dark grounds.
- **Suspected 2x enlargement.** Normalize RGB under zero alpha. For every native row and column count RGBA changes from index i−1 to i by odd/even i. Uniform doubling confines changes to one parity per axis, depending on crop origin. Flat regions give no evidence. Mixed parity still permits local heavy strokes. Inspect those at integer zoom and 1x.
- **Drift or repeated glitches.** Measure solid landmarks separately from padding and shadows. A 457-pixel fence with 13 columns of right shadow centers at 228.5 from the left edge, then 241.5 after mirroring. Register attachments accordingly. Inspect adjacent actions and repair every affected frame while preserving grips, pivot, tags and durations.
- **Blank or clipped export.** Compare flattened RGBA and opaque counts before and after import, before camera scaling. Check color mode, visibility, masks, exporter alpha, slice bounds and every tile join across the full repeated span.

Keep editable passes separate from exports. Show same-size before/after crops and a gameplay screenshot at the target resolution. Check unchanged regions and name any unverified views.
