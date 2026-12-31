# Drawing Pixel Art in Besprited

Grounded in Derek Yu’s [Pixel Art Tutorial: Basics](https://www.derekyu.com/makegames/pixelart.html) & [Common Mistakes](https://www.derekyu.com/makegames/pixelart2.html) and Dinky Diner’s production `besprited-mcp` craft workflow.

## 1. Choose a starting point

- **Local repair.** Open the strongest generated sprite with `besprited_open` (`source: "A1"`, `layerPreset: "derek_yu"`, `connectWidget: true`). Check `besprited_list_layers`. If there is a `"Notes"` layer or other annotation, read `besprited_review_notes` and preserve the notes.
- **Keep `"Generated base"` visible.** Compare the full sprite at 8× and 1×. Identify specific defects such as an uneven sole, a jagged shoulder or a stray matte pixel. Correct them directly on the base with 1×1 edits. Erase replaced pixels with `rgba: [0, 0, 0, 0]` so they cannot show through a new contour.
- **Major changes to pose, angle or costume.** Generate candidates with `run_comfy_workflow` using `krea2-pixel` or `krea2-pixel-ref`. To switch candidates in the same document, call `besprited_import_layer` with `{source: "E2", layerName: "Generated base", mode: "replace_layer"}`. Use `"new_layer"` or `"overlay"` to keep the original.
- **Drawing from scratch.** Use `besprited_create` for a requested scratch drawing, tiny icon or prop. Concept images can guide pose and composition. Draw production pixels on the native grid. For characters, finish the structural line drawing before region fills, shading and selective interior outlines.

## 2. Character linework

These checks apply to drawing a character from scratch. For tiled geometry see [dimetric drawing](besprited-dimetric.md). For procedural effects and actor masks see the [Luau playbook](luau-playbook.md).

1. **Never draw only an outer perimeter contour.** Draw the `#21215c` silhouette and the major interior seams. Check that the face, hands, props and costume read before the first fill.
2. **Never generate outlines with scripts, scanline tables, or math shapes.** Place `1x1` runs deliberately with `besprited_preview_patch` and `besprited_paint`. Inspect each part at `8x` for doubled diagonals and `2x2` elbows.
3. **Never fill a hull with horizontal `y`-band color stripes.** Paint each anatomical and garment region separately inside your closed line drawing.
4. **Never color before the monochrome line drawing passes visual review.** If hiding fills leaves an unrecognizable outer shell, stop and finish the interior structural sketch first.
5. **Never chunk `8x` slices at Spellsource sizes.** Sprites `<= 128x128` fit in one full unchunked `8x` PNG (`512x512` for `64x64`, `1024x1024` for `128x128`). Inspect the entire sprite at `8x` after every step, and verify silhouette/value grouping at `1x` native scale.

---

## 3. Open, Create & Baseline Snapshot

Open an existing sprite (`A1..An` or card sprite) or create a blank layered canvas with `"derek_yu"` layers (`Outline`, `Interior outlines`, `Fill`, `Shading`, `Notes`), then save a baseline snapshot:

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_alley_lookout",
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
    "cardKey": "minion_alley_lookout",
    "operation": "besprited_create",
    "opArguments": {
      "width": 64,
      "height": 64,
      "frames": 1,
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
    "cardKey": "minion_alley_lookout",
    "operation": "besprited_snapshot",
    "opArguments": { "name": "before-pass", "frame": 0 }
  }
}
```

Always pass the `revision` returned by each edit as `expectedRevision` on the next call.

---

## 4. Step 1 — Draw the Complete Structural Line Art (`Outline` + `Interior outlines`)

Treat line art as an ink sketch you could ship as a black-and-white comic sprite.

### Proportions & Grounding (`64x64` Spellsource Standard)
- Leave clean transparent margin on all four sides (target ~44–52px total height, centered horizontally, soles planted cleanly around `y = 54..58`).
- Use stocky 2.5–3-head proportions so faces and props stay legible at card size:
  - Head + hood/hat: ~14–18px tall
  - Torso + arms + held prop: ~16–20px tall
  - Legs + boots: ~12–16px tall

### Draw Part by Part, Foreground Over Background
Draw foreground features complete first, then stop occluded background lines cleanly where they meet the foreground contour (never run two parallel lines side by side):

1. **Head, hood/helmet, and face**: Outer hood/skull arc on `"Outline"`, inner hood opening, brow, jaw, and pupil-less `1x2` dark vertical eye bars (or `1px` dot + glint) on `"Interior outlines"`.
2. **Held props and hands** (binoculars, lantern, blade, staff): Draw the prop silhouette and gripping hands clearly in front so the prop reads immediately at `1x`, stopping coat or chest lines behind it.
3. **Collar, shoulders, sleeves, and torso**: Separate left and right arms/sleeves from the torso, draw the collar break, coat lapels/opening, and belt/waist seam.
4. **Hem, legs, and boots**: Break the lower silhouette cleanly with a clear coat hem, separated legs/stance (leave negative space between boots where appropriate), and flat grounded soles.

### `1x1` Line Craft (Derek Yu)
- **Straight edges**: Keep axis-aligned (horizontal/vertical) or repeating `2:1` dimetric steps (`(x + 2i, y ± i)`; see [besprited-dimetric.md](besprited-dimetric.md)).
- **Curve easing**: Change pixel run lengths monotonically around every curve (`5 -> 3 -> 2 -> 1 -> 1 -> 2 -> 3 -> 5`). Never invert run lengths mid-curve (`3 -> 1 -> 2 -> 1`), which creates an obvious jaggy kink.
- **Diagonal corners**: Step corners diagonally without filling the inside elbow pixel. If `(24, 14)` steps to `(23, 15)`, leave `(24, 15)` to interior fill/shading so you never form a `2x2` ink block.
- **Symmetric ovals, goggles, lenses & simple primitives first**: For round or symmetric sub-parts (goggles, lenses, shields, medallions, wheels), start with literal, clean geometric primitives—two crisp circles or ovals side by side—before adding chamfers, bevels, or perspective tweaks. Place one clean quadrant by hand, mirror it across the center, and inspect the four joins at `8x`.
- **Small-sprite economy**: Keep primary structural seams (hood opening, face/eyes, props, collar, sleeves, lapels, belt, boots). Omit only sub-pixel micro-clutter (tiny finger gaps on a 3px hand, teeth, cloth weave).
- **Reuse one `.aseprite` file per card**: Iterate in `/workspace/artifacts/<cardKey>.aseprite` (using `besprited_snapshot` and undo history) rather than spawning multiple differently-named `.aseprite` files unless the designer explicitly asks for a separate side-by-side draft.

### Place Deliberate `1x1` Runs (`besprited_preview_patch` -> `besprited_paint`)
Preview each anatomical stroke batch at `zoom: 8` using `layerPath` + `rgba` + compact `[[x, y], ...]` coordinate tuples (or `batches: [{ layerPath, rgba, pixels: [[x, y], ...] }]` for multi-layer strokes). This returns a revision-bound **`previewId`** plus the full unchunked `8x` composite and `8x` magenta changed-pixel diff. Inspect it visually, then commit by passing the exact returned `previewId` to `besprited_paint` (or paint directly with `layerPath`/`batches` + `rgba` + `pixels`):

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_alley_lookout",
    "operation": "besprited_preview_patch",
    "opArguments": {
      "layerPath": "Outline",
      "zoom": 8,
      "rgba": [33, 33, 92, 255],
      "pixels": [
        [28, 10], [29, 10], [30, 10], [31, 10],
        [26, 11], [27, 11], [32, 11], [33, 11],
        [25, 12], [34, 12]
      ]
    }
  }
}
```

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_alley_lookout",
    "operation": "besprited_paint",
    "opArguments": { "previewId": "<exact-previewId-returned-by-besprited_preview_patch>" }
  }
}
```

If a committed pass reads poorly, call `besprited_undo` (`{ "steps": 1 }`) cleanly instead of painting messy cover-ups.

---

## 5. Step 2 — Clean Jaggies & Junctions (The Uncolored Line-Art Gate)

Before painting a single fill pixel, audit `"Outline"` (and `"Interior outlines"`) mechanically and visually at `zoom: 8`:

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_alley_lookout",
    "operation": "besprited_audit_outlines",
    "opArguments": {
      "targetLayer": "Outline",
      "zoom": 8,
      "includeImage": true
    }
  }
}
```

- **Zero clumps**: Fix until `blocks2x2 == 0`, `blocks3x2 == 0`, and `blocks2x3 == 0` (excluding deliberate solid features like `1x2` eyes).
- **T/Y/X junctions**: Where an interior seam meets the exterior contour, composite layers often create a `2x2` knot. Probe the junction with `besprited_probe_pixels` (`points: [[x, y], ...]`) and keep only **one** ink pixel at the shared elbow by stopping the subordinate line `1px` short or shifting its join by `1px`.
- **Monochrome readability check**: Inspect the full unchunked `8x` line drawing (and mentally squint at `1x`):
  - Walk every curve by eye to catch `3-1-2` stair-step kinks that `2x2` detectors miss.
  - Confirm that the character's pose, head/face, held prop, arms/sleeves, coat/belt, and boots all read unmistakably **with zero color**.
  - When collaborating step-by-step on a new or redesigned sprite—and ALWAYS when the designer asks to **"just show me the outlines"** or pause at a stage—**stop right after the clean monochrome line drawing** and present it for approval instead of continuing into fills or shading in the same turn.

---

## 6. Step 3 — Region-Bounded Flat Fills (`Fill`)

1. Paint solid basecoats on `"Fill"` **one anatomical/material region at a time** bounded by your Step 1–2 linework (hood, face/skin, prop metal, glass lenses, coat body, lining/lapels, sleeves, gloves, trousers, boots).
2. Keep a disciplined palette (~10–18 colors for a `64x64` sprite) with clear value separation between the focal face/prop, torso garment, and legs/boots.
3. **Extend fills underneath `"Outline"` and `"Interior outlines"`** so recoloring or hiding an interior seam never opens a transparent pinhole.
4. Check for pinholes and orphan specks:

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_alley_lookout",
    "operation": "besprited_inspect_fills",
    "opArguments": {
      "targetLayer": "Fill",
      "connectivity": 4,
      "maxStrayArea": 4,
      "zoom": 8
    }
  }
}
```

Eliminate all unintended `enclosedHoles` and `straySmallFills` before shading.

---

## 7. Step 4 — Directional Form Shading (`Shading`)

- **One top-left light source**: Place highlights on upper-left planes, form shadows on lower-right/underside planes, and tight contact occlusion where overhanging parts cast shadows (under a hood brim, under a collar, behind a held prop).
- **2-tone vs. 3-tone discipline**:
  - Use **2 values** (base + shadow, or base + highlight) on small planes, narrow straps, trims, and fingers.
  - Use **3 values** (highlight + midtone + shadow) only on larger rounded volumes where the midtone reads as a **continuous shape at `1x` native scale** (squint test). If a midtone shrinks to a 1px concentric ring hugging the outline ("pillow shading"), remove it.
- **Follow 3D cross-sections**: Curve shadow boundaries across domes, sleeves, hoods, and cylinders—never slice a rounded form with a straight horizontal or vertical line.
- **Highlights & texture**: Avoid `2x2` or `3x3` square specular blocks; use `1x1` glints, two short `1px` runs offset by `1px`, or open `+` sparkles. Keep dithering minimal, strictly between adjacent ramp tones, and away from eyes and focal contours.

---

## 8. Step 5 — Selective Interior Outlines ("Sel-Out")

- Keep `#21215c` (`[33, 33, 92, 255]`, palette slot `0` ink) on the **exterior silhouette** and on major foreground-over-background overlaps (e.g., an arm or held prop crossing in front of a coat).
- Recolor the interior structural lines on `"Interior outlines"` (garment seams, hood inner fold, coat lapels, belt edges, prop details) to a **darker shade from each material's own ramp**—deep plum inside mauve cloth, deep navy inside slate coat, dark bronze inside brass, deep umber inside leather—never harsh `#21215c` slicing across lit faces or cloth.
- Verify with `besprited_probe_pixels` (`offPaletteCount === 0`) and `besprited_validate_groups` that there are no double-stacked outline pixels, no `#21215c` left on lit interior seams, and 100% opaque fill coverage underneath every outline pixel.

---

## 9. Step 6 — Utility Lua (`besprited_lua`), Multi-Frame Animation & Sign-Off

### Where `besprited_lua` Belongs (and Where It Does Not)
- **Use `besprited_lua` ONLY for**:
  - Creating/organizing layers, groups, frames, tags, and palettes
  - Mirroring an already-clean hand-placed quadrant across an axis (then inspecting the joins at `8x`)
  - Selective-outline (sel-out) recoloring of `"Interior outlines"` or palette swaps across cels
  - Seeded region flood-fills strictly inside an already-approved, closed Step 1–2 line drawing
  - Multi-frame animation cel/tag assembly
- **Never use `besprited_lua` to generate exterior contours, scanline hulls, ellipses, or horizontal `y`-band fills.**
- **Indexing rules**: MCP `frame`/`layer` arguments are **`0`-based**; Lua tables (`s.frames[1]`, `s.layers[1]`, `l:cel(1)`) are **`1`-based** (`s.palettes[1]:getColor(slot)` uses `0`-based slot indices); `cel.image:getPixel`/`drawPixel` use **cel-local** coordinates (`ix = canvasX - cel.position.x`, `iy = canvasY - cel.position.y`). Errors leave the document unchanged; committed runs undo cleanly in one `besprited_undo`.

Example — sel-out recoloring of interior seam pixels on `"Interior outlines"` inside a region:

```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_alley_lookout",
    "operation": "besprited_lua",
    "opArguments": {
      "frame": 0,
      "params": { "r": 84, "g": 42, "b": 78, "x0": 22, "y0": 18, "x1": 42, "y1": 44 },
      "source": "local s = app.activeSprite\nlocal p = app.params\nlocal interior\nfor _, l in ipairs(s.layers) do if l.name == 'Interior outlines' then interior = l end end\nif not interior then error('missing Interior outlines layer') end\nlocal cel = interior:cel(1)\nif not cel then error('empty Interior outlines cel') end\nlocal im = cel.image:clone()\nlocal sel = app.pixelColor.rgba(p.r, p.g, p.b, 255)\nlocal count = 0\nfor it in im:pixels() do\n  local cx, cy = it.x + cel.position.x, it.y + cel.position.y\n  if app.pixelColor.rgbaA(it()) > 0 and cx >= p.x0 and cx <= p.x1 and cy >= p.y0 and cy <= p.y1 then\n    it(sel)\n    count = count + 1\n  end\nend\ncel.image = im\nprint('recolored ' .. count .. ' interior seam pixels')"
    }
  }
}
```

### Multi-Frame Animation & Final Sign-Off
- Keep the **fixed full canvas** and the same 50 PPU foot pivot across cels. In `besprited_lua`, `local s = app.activeSprite` followed by `local f = s:newFrame()` appends a copy of the last frame. For a blank insertion use `besprited_structure` with `kind: "insert-frame"`, a zero-based `index` and the current `expectedRevision`. Use `besprited_copy_region` for a partial transfer.
- For new animation use **12 FPS**. Repeat 83, 84, 83 ms across the cels, including the first one. Lua frame durations are in seconds. For a new sequence starting at frame 1, set `f.duration = ({0.083, 0.084, 0.083})[(f.frameNumber - 1) % 3 + 1]` for each frame. Keep intentional holds. Unity can tween paths at 60 FPS between drawings, snapping the final position to the pixel grid.
- **Final check**: Inspect the full unchunked sprite at **`8x`** (clean junctions, zero stray pixels, clean sel-out) and verify **`1x` native readability** (silhouette, face, props, value grouping), then call `besprited_save` to persist to `/workspace/artifacts/<cardKey>.aseprite`.
