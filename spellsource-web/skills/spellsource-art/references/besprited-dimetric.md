# Drawing props and ground in 2:1 dimetric view

## Measure the scene

Compare the source with the destination frame. Measure the opening, an upright object and a ground marking separately. The camera can project floor pixels differently from upright pixels. Mark the contact point and copy the shadow vector from the foot of a nearby post of equal height.

Use a concept for composition. Redraw at native resolution with the 1x1 pencil. Give a small scene one distinctive ground shape, one foreground object and a few quiet accents. For a pier, draw continuous edges first and check that water reads on both sides at 1x.

## Build the footprint

On the projected grid, step one row up or down for every two pixels across. Keep verticals plumb and level rails on one row. After [capturing the target](besprited-drawing.md), adapt this MCP paint example to a visible layer with room for the edge. Each pair shares a row. Reverse the row increment for the other slope.

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "active",
    "operation": "besprited_paint",
    "opArguments": {
      "frame": 0, "layer": 0,
      "pixels": [
        {"x": 4, "y": 4, "rgba": [33, 33, 92, 255]},
        {"x": 5, "y": 4, "rgba": [33, 33, 92, 255]},
        {"x": 6, "y": 5, "rgba": [33, 33, 92, 255]},
        {"x": 7, "y": 5, "rgba": [33, 33, 92, 255]},
        {"x": 8, "y": 6, "rgba": [33, 33, 92, 255]},
        {"x": 9, "y": 6, "rgba": [33, 33, 92, 255]}
      ]
    }
  }
}
```

With screen y increasing down, each run starts at (x+2i, y±i). Begin the next segment after n runs at (x+2n, y±n). Count shared corners once. Check geometric endpoints against |dx| = 2|dy|, allowing for the final painted pixel ending one column short.

Build both ground axes explicitly. Rotating a rectangle makes its return edge too steep. For a chest lid start at (18,4) and use vectors (20,10) and (−12,6). Trace through (38,14), (26,20) and (6,10), then close. Drop those three near corners eight pixels vertically for the body. Keep parallel edges parallel. Screen UI and front-facing cabinet doors can stay square.

## Tile without seams

Follow the neighboring tile’s anchor, edge ownership and height step. For a 32x16 diamond place cell (i,j) at origin + i(16,8) + j(−16,8), then subtract elevation from screen y. A 64x32 tile doubles both ground vectors. Choose height independently.

For a fresh solid mask, use half-open spans. This JavaScript helper returns source coordinates to offset and color before batching. For height 16, rows widen from 2 to 30 in steps of four and mirror, covering 256 pixels. Continuous corners at x=32 or y=16 lie outside the raster.

```js
function diamond(height = 16) {
  const points = [];
  for (let y = 0; y < height; y++) {
    const k = Math.min(y, height - 1 - y);
    for (let x = height - 1 - 2*k; x < height + 1 + 2*k; x++) {
      points.push({x, y});
    }
  }
  return points;
}
```

Stamp a 5x5 patch and count solid contributions before compositing decoration. Each interior pixel needs exactly one owner. Check path exits, texture repeats and shared corners at 1x and integer zoom.

## Separate planes before texture

For a crate, distinguish the lit lid, shaded near face and contact shadow with local colors. One quiet brace can imply the construction. For a mooring post, draw the cap, shaft and rope attachment in that order. In a distant skyline, try a single opaque ink and leave sky between the legs of a water tower.

Keep ground, markings and props on separate editable layers when available. Check the mounted result at 1:1 and capture the intended display size. Inspect mask coverage, clearance from controls and whether thin lines survive the camera.

Keep the play area legible. Test opposite camera directions and extreme crops. Move intrusive scenery while preserving pixel pitch. On a roof, establish eave and ridge, add one-pixel ribs and light a few sunward edges. Align patches to the plane. Group wear where it belongs, with rust below fasteners, moss along damp foundations and tracks through gates. Taper irregular foliage at layer joins and leave visible path between overhanging branches.

For a requested model edit, supply the native composite and specify fixed geometry. Register selected regions on separate layers, protect the playable center and remap opaque colors to approved ramps. Inspect contours at 1x even if every color matches.

## Stage and review

Use an upright wall behind a worktop and show cabinet faces below the near lip. Size props against one familiar object. Group related objects with uneven gaps in opposite corners, leaving the center free for play. Keep decoration distinct from loot, hazards, targets and controls.

- Follow a 2:1 ridge with a bag’s main fold, turn the return down the opposite slope, round the crest and bend stripes over it. Add one connected wedge of shadow beneath.
- Ease runs around a loop or brim, for example 5, 3, 2, 2, 1 before switching dominant axis. Preserve handle openings. Draw a hat’s brim, crown, crescent shadow and ribbon before weave. Connect foliage at the dark base and separate a few lit tips. Simplify tiny scenes into groups if they dissolve at display size.
- For generated studies use one relevant crop at a time. If unrelated motifs leak in, compare a text-only study. Keep lighting coherent across extensions and remeasure generated angles on the native grid.

Keep the ground anchor stable across states. Separate shadow, body and foreground occlusion when needed. Move an actor behind, beside and in front. Check overhang, tips and shadows. Exclude construction overlays. After import verify frame rectangles, spacing, filtering, compression and integer placement. Watch for atlas bleed and jitter on a busy board. On mobile, capture the smallest visible page with browser controls showing and again after resize. Multiply CSS dimensions by the current device pixel ratio to check backing resolution.
