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

## Apply one change and inspect it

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
