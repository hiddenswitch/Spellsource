# Drawing from references in Besprited

## Decide what to keep

Inspect the supplied image and the current sprite together. For an earlier Workshop image, use `search_workshop_artifacts` and then `read_workshop_artifact` with its message, tool call and artifact IDs and `includeImage: true`. A badge alone can identify different images in different conversations.

Pick the cues that make this subject recognizable at card size. For a brass owl on books, the ear tufts, paired eyes and stepped book spines might matter more than individual feathers. Use the reference for pose and proportions, the existing card for pixel pitch, palette and outline, and the designer’s request to decide what may change.

## Draw and diagnose

- For a new sprite, use Derek Yu’s [Pixel Art Tutorial: Basics](https://www.derekyu.com/makegames/pixelart.html). Choose the [small sprite approach](https://www.derekyu.com/makegames/pixelart.html#small_sprite) when every pixel counts. Block in a readable silhouette and separate touching shapes with gaps or contrasting values. On [larger sprites](https://www.derekyu.com/makegames/pixelart.html#big_sprite), sketch the pose, then [clean the contour](https://www.derekyu.com/makegames/pixelart.html#jaggies). Follow the length of each stair step around a curve and fix abrupt bumps.
- For a correction, use Yu’s [Pixel Art: Common Mistakes](https://www.derekyu.com/makegames/pixelart2.html). If details disappear, merge near-identical shades and increase contrast at the focal point. If the form looks inflated, replace concentric shading with light and shadow on distinct planes. If the pose looks stiff, try offsetting a shoulder or widening a thin limb enough to show its shadow.
- For Spellsource’s standard sprites, keep the one-pixel `#21215c` perimeter, three-tone ramps, top-left light and binary alpha. Preserve intentional single-pixel details such as eye bars. Check the result at actual display size as well as editor zoom.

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
