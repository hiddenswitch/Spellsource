# Drawing Small Pixel Art from References in Besprited (Dinky Diner + Derek Yu `8x` Pipeline)

Distilled from Derek Yu’s [Pixel Art Tutorial: Basics](https://www.derekyu.com/makegames/pixelart.html) & [Common Mistakes](https://www.derekyu.com/makegames/pixelart2.html) and Dinky Diner’s production `besprited-mcp` small-sprite methodology.

## Core Principles & Non-Negotiable Anti-Patterns

1. **Never trace, downscale, quantize, or threshold a generated concept image into production pixels.**
   - Concept images (from `search_reference_art`, `Ideogram 4` T2I via `run_comfy_workflow` `"ideogram-4"`, `Ideogram 4.6` ref+T2I edits via `"ideogram-4.6-edit"`, or `generate_card_art_variations`) and native `1x1` pixel art are separate mediums.
   - Use concept references to lock silhouette proportions, pose asymmetry, color ramps, and focal landmarks—or import a generated `-cv3` sprite (`source: "A1"`) only as a rough block-in whose outlines, fills, shading, and sel-out seams you actively clean on the native `1x1` grid.
2. **Never draw ONLY an outer perimeter silhouette or fill a hull with horizontal `y`-band stripes.**
   - An outer `[x1:x2]` scanline contour with an empty interior produces a flat potato blob, not a drawing. Stage 1 line art MUST include **both** the exterior silhouette **and** every primary interior structural line (head/hood opening, face/eyes/visor, held props & hands, neck/collar, shoulder & sleeve seams, coat lapels/belt, legs/boots).
   - Never hide a usable generated `-cv3` sprite (`Generated base`) and rewrite the entire character from blind scanline integer spans unless explicitly asked for a scratch redraw; refine and sculpt the existing forms or build a complete articulated structural sketch first.
   - Never use `2x2` strokes or dump naive geometric/Bezier/SDF rasterizations into MCP. Subtracted or rasterized ellipses create doubled diagonal walls, tetromino clumps, and uneven thicknesses. Place every `1x1` run deliberately.
3. **Never jump ahead to fills or shading while the `1px` line drawing still lacks interior form structure or has jaggies, `2x2` L-corners, or T-junction clumps.**
   - **Uncolored Line-Art Test**: Before painting a single fill pixel, view the uncolored `8x` line drawing alone — you must immediately recognize the character's pose, face/focal landmarks, held props, limbs, and garment boundaries (not just an empty outer potato contour).
4. **Always check for human annotations first (`besprited_list_layers` + `besprited_review_notes`)** when editing an existing `.aseprite` document so circled notes on `"Notes"` are honored and never overwritten blindly.

---

## Pre-Flight & Zero-Token Sandbox Setup

Open an existing variation/card sprite or create a fresh layered canvas in the sandbox with `"derek_yu"` layers:
- When editing a generated `-cv3` starting sprite (`A1..An`) or assigned card sprite:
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
- When constructing a crisp small pixel sprite from scratch (e.g., guided by an Ideogram 4 / 4.6 concept study or grounded photo):
  ```json
  {
    "name": "edit_aseprite_asset",
    "arguments": {
      "cardKey": "minion_brass_owl",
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
- Save a baseline snapshot before major passes so you can verify exact changes at the end:
  ```json
  {
    "name": "edit_aseprite_asset",
    "arguments": {
      "cardKey": "minion_brass_owl",
      "operation": "besprited_snapshot",
      "opArguments": { "name": "before-pass", "frame": 0 }
    }
  }
  ```

---

## The Ordered 6-Stage Dinky Diner Small-Pixel-Art Pipeline

### Stage 1: Structural Line Art First (`Outline` + `Interior outlines` — Complete Drawing, NOT Just Outer Perimeter)
1. **Draw the Full Sketch — Exterior Contour AND Interior Form Boundaries**:
   - A pixel-art outline pass is a **complete structural drawing**, never just a hollow outer boundary hull.
   - Draw the exterior `#21215c` silhouette on `"Outline"` **and** draw every major internal form boundary on `"Interior outlines"` (or sketch all primary lines first, then move/recolor interior seams in Stage 5):
     - Head/hood/helmet opening, brow, jaw, and face plane
     - Focal landmarks & held props (eyes, binoculars/weapons/staves, hands gripping props, ears/horns)
     - Neck, collar, shoulders, sleeves, cuffs, and arms separated clearly from the torso
     - Coat lapels, tunic hem, belt/waist, straps, legs, knees, and boots
   - **Pass the Uncolored Line-Art Test at `8x`**: Inspect the `8x` line drawing before any fills. If hiding fills leaves an unrecognizable outer blob, keep sketching interior structural forms until the drawing reads cleanly as black-and-white line art.
2. **Monotonic Curve Run-Length Easing**:
   - Around any curve or arc, change pixel run lengths monotonically (`5 -> 3 -> 2 -> 1 -> 1 -> 2 -> 3 -> 5`).
   - Never invert run lengths mid-curve (e.g. `3 -> 1 -> 2 -> 1`), which creates an unmistakable jaggy bump.
3. **Diagonal `1px` Corner Turns (Zero L-Elbows)**:
   - Turn corners diagonally without filling the inside elbow pixel. If `(7,3)` steps to `(6,4)`, leave `(7,4)` to the interior fill/shade rather than forming a `2x2` ink block.
4. **Projection Strides**:
   - Use clean horizontal (`dy = 0`), vertical (`dx = 0`), or `2:1` dimetric (`2 across, 1 up/down`, `(x + 2*i, y ± i)`) runs for straight structural edges (see [besprited-dimetric.md](besprited-dimetric.md)).
5. **Small-Sprite Economy (Drop Micro-Clutter Only — Keep Structural Seams!)**:
   - At `32x32`–`64x64`, omit only *micro-clutter* that turns muddy at `1x` (individual finger-gap lines on a 3px hand, individual teeth, tiny cloth weave); use pupil-less `1x2` dark vertical eye bars (or `1px` dot + glint).
   - **Keep** primary anatomical and garment linework (hood opening, face/props, collar, sleeves/arms, coat opening/belt, boots), and stop occluded background lines cleanly at the foreground silhouette instead of running two outlines parallel.

### Stage 2: Fix Jaggies, `2x2` Doubles & T/X Junctions (`besprited_audit_outlines` + `besprited_probe_pixels`)
Before painting fills, audit the outline mechanically and visually at `zoom: 8`:
```json
{
  "name": "edit_aseprite_asset",
  "arguments": {
    "cardKey": "minion_brass_owl",
    "operation": "besprited_audit_outlines",
    "opArguments": {
      "targetLayer": "Outline",
      "zoom": 8,
      "includeImage": true
    }
  }
}
```
- **Target `blocks2x2: 0`, `blocks3x2: 0`, `blocks2x3: 0`** (barring deliberate solid features like `2x2` eye sockets, verified visually).
- **T/Y/X Junction Cleanup**: Where an interior seam meets the exterior `#21215c` perimeter, separate layers often form a `2x2` clump when composited together. Probe junction coordinates with `besprited_probe_pixels` (`points: [[x, y], ...]`) and **keep only ONE ink pixel at the shared elbow** by stopping the subordinate seam `1px` short or shifting its join by `1px`.
- Walk every curve visually on the full unchunked `8x` composite PNG (`1024x1024` for `128x128` sprites, `512x512` for `64x64` sprites—never chunk `8x` scale sub-slices at Spellsource sprite resolutions) to catch `3-1-2` stair-step kinks that `2x2` clump detectors do not flag.

### Stage 3: Region-Bounded Flat Fills (`Fill` Layer + `besprited_inspect_fills`)
1. **Fill Distinct Anatomical & Material Regions (Never Crude `y`-Band Stripes!)**:
   - Paint solid basecoats on `"Fill"` **by anatomical and garment region** bounded by your Stage 1 line drawing (hood/hat, face/skin, binoculars/prop metal & lenses, coat body, lapels/lining, sleeves, gloves, pants, boots)—never flood-fill an outer hull with horizontal `y`-threshold color stripes.
   - Extend adjoining material basecoats underneath `"Outline"` and `"Interior outlines"` seams so recoloring or toggling outlines never reveals transparent pinholes.
2. **Audit Fills for Pinholes & Orphan Specks**:
   ```json
   {
     "name": "edit_aseprite_asset",
     "arguments": {
       "cardKey": "minion_brass_owl",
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
   - Eliminate unintended `enclosedHoles` (`1x1` acute corner pinholes) and `straySmallFills` outside the silhouette.

### Stage 4: Form Shading, Highlights & Cluster Volume (`Shading` Layer)
1. **Consistent Top-Left Light**:
   - Place lit planes/highlights on upper-left surfaces, form shadows on lower-right/underside planes, and tight contact occlusion where forms meet.
2. **2-Tone vs. 3-Tone Value Discipline**:
   - Use **2 values** (base + shadow, or base + highlight) on small planes, thin straps, and trims.
   - Use **3 values** (highlight + midtone + shadow) only on larger rounded volumes where the midtone still reads as a **continuous plane at `1x` native scale** (squint test)—never a `1px` concentric banding ring hugging the perimeter ("pillow shading").
3. **Cluster Shape Discipline**:
   - Curve shadow boundaries with the 3D cross-section of armor, bells, claws, sleeves, and domes—never slice a curved volume in half with a straight line.
   - Avoid `2x2` or `3x3` square specular glint blocks; use `1x1` glints, two short `1px` rows offset by `1px`, or open `+` sparkle clusters.
   - Soften shadow transitions by rounding cluster corners first; keep dithering minimal, strictly between adjacent ramp tones, and away from eyes and focal silhouettes.

### Stage 5: Interior Outline Colors / Selective Outlining ("Sel-Out")
1. **Exterior Perimeter vs. Interior Seams**:
   - Keep `#21215c` (`[33, 33, 92, 255]`, palette slot `0` ink) on the **outer silhouette** (and between distinct overlapping gameplay objects so separate items stay readable).
   - Recolor internal surface seams, folds, veins, armor plates, and engravings (on `"Interior outlines"` or interior pixels of `"Generated base"`) to a **darker shade from that material's own color ramp** (e.g., deep rust-gold inside honey-gold brass, deep pine inside teal/emerald cloth, deep crimson inside scarlet fabric)—**never** dark exterior `#21215c` ink slicing across lit interior forms!
2. **Validate Layer Groups & Palette Purity**:
   - Use `besprited_probe_pixels` (`offPaletteCount === 0`) and `besprited_validate_groups` (when using separate `"Interior outlines"` and `"Outline"` layers) to confirm zero double-stacked outline pixels, zero slot-`0` exterior ink on interior seams, and 100% opaque fill backing underneath every outline pixel.

### Stage 6: Live Lua 5.4 Scripting (`besprited_lua`), Guarded `8x` Preview -> Atomic `besprited_paint` & Multi-Step Vision Loop
1. **Multi-Step Vision Loop (Full Unchunked `8x` up to `1024x1024` Throughout Every Step)**:
   - At Spellsource sprite resolutions (`<= 128x128`), a `128x128` sprite at `8x` is **`1024x1024`** (`64x64` is `512x512`, `32x32` is `256x256`). **Never chunk or tile `8x` scale sub-region slices**—inspect the entire sprite at full `8x` (`<= 1024x1024`) in a single unchunked frame!
   - Every Besprited step returns the **full unchunked `8x` nearest-neighbor composite PNG** (plus a **full unchunked `8x` magenta changed-pixel diff PNG** on `besprited_lua` and `besprited_preview_patch`) directly as inline vision image blocks to the model.
   - Always inspect the returned `8x` image before issuing the next step! Divide `8x` visual features back to **native `1x` pixel coordinates** (`0..width-1`, `0..height-1`) and pass the previous step's returned `revision` as `expectedRevision` so multi-step edits chain deterministically without stale-revision drift.
2. **Lua 5.4 Live-Document Scripting (`besprited_lua`)**:
   - Use `besprited_lua` whenever constructing multi-pixel silhouette arcs, scanning/recoloring existing pixels (`for pt in im:pixels() do ... end`), building multi-frame animation cels/tags, or running palette/sel-out passes in one atomic, undoable transaction:
   ```json
   {
     "name": "edit_aseprite_asset",
     "arguments": {
       "cardKey": "minion_brass_owl",
       "operation": "besprited_lua",
       "opArguments": {
         "frame": 0,
         "params": { "mode": "selout" },
         "source": "local s = app.activeSprite\nlocal outline\nfor _, l in ipairs(s.layers) do if l.name == 'Outline' then outline = l end end\nlocal cel = outline:cel(1) or s:newCel(outline, 1)\nlocal im = cel.image:clone()\nlocal ink = app.pixelColor.rgba(33, 33, 92, 255)\nfor x = 20, 27 do im:drawPixel(x - cel.position.x, 12 - cel.position.y, ink) end\ncel.image = im\nprint('drew top brow run')"
       }
     }
   }
   ```
   - **Lua Indexing Rules**: MCP `frame` and `layer` arguments in `opArguments` are **`0`-based**, whereas Lua tables (`s.frames[1]`, `s.layers[1]`, `l:cel(1)`) are **`1`-based** (`s.palettes[1]:getColor(slot)` uses `0`-based palette slot indices `0..#pal-1`), and `cel.image:drawPixel(ix, iy, color)` uses **cel-local** coordinates (`ix = canvasX - cel.position.x`, `iy = canvasY - cel.position.y`). Any Lua error or timeout leaves the document completely unchanged, and any committed `besprited_lua` step can be reverted cleanly with `besprited_undo`.
3. **Preview Surgical `1x1` Batches (`besprited_preview_patch`)**:
   ```json
   {
     "name": "edit_aseprite_asset",
     "arguments": {
       "cardKey": "minion_brass_owl",
       "operation": "besprited_preview_patch",
       "opArguments": {
         "layerPath": "Shading",
         "zoom": 8,
         "pixels": [
           { "x": 22, "y": 14, "rgba": [255, 243, 176, 255] },
           { "x": 23, "y": 14, "rgba": [255, 243, 176, 255] },
           { "x": 22, "y": 15, "rgba": [224, 159, 62, 255] }
         ]
       }
     }
   }
   ```
4. **Commit Atomically via `previewId` (`besprited_paint`)**:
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
   - If a committed pass reads poorly, call `besprited_undo` (`{ "steps": 1 }`) cleanly instead of painting messy cover-ups.
5. **Multi-Frame Animations (`besprited_lua` or `besprited_structure` + `besprited_copy_region`)**:
   - Keep every frame on the **fixed full canvas** (never tight-crop individual frames, which shifts the 50-PPU foot pivot!). Duplicate or insert frames (`besprited_structure` with `kind: "duplicate-frame"` / `"insert-frame"`, `duration: 100`), copy invariant masses with `besprited_copy_region`, and animate arcs/follow-through on the native `1x1` grid. Binary `.aseprite` animations run directly in the Unity game runtime at `50 PPU` with `FilterMode.Point`.
6. **Multi-Scale Sign-Off & Save (`besprited_capture` + `besprited_save`)**:
   - Inspect the full unchunked sprite at **`8x` (`1024x1024` for `128x128` sprites)** (individual pixel grid, zero `2x2` elbows or pinholes) and verify overall silhouette/value grouping, then call `besprited_save` to persist to `/workspace/artifacts/<cardKey>.aseprite`.
