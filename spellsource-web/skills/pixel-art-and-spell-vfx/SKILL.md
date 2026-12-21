---
name: pixel-art-and-spell-vfx
description: >-
  Generate in-distribution -cv3 Spellsource pixel-art sprites via Flux3/Qwen LoRA diffusion, create or
  edit non-pixel-art concept studies via Ideogram 4 (T2I) and Ideogram 4.6 (ref + T2I edits), chain
  referenceBadge and style-sheet conditioning, draw or refine small pixel art in Besprited MCP using the
  6-stage Dinky Diner / Derek Yu pipeline (outlines -> jaggies & junctions -> fills -> shading -> sel-out
  interior outlines -> 8x + 1x sign-off), and author 10-FPS stepped ParticleHierarchySpec v1.0 spell VFX
  for live Unity WebGL preview. Activate whenever generating or editing card pixel art, sprites, or spell VFX.
---

# Spellsource `-cv3` Pixel Art, Ideogram Concept References, Besprited `8x` Drawing & Stepped Spell VFX

Follow this workflow whenever generating card art variations, batch-generating cohesive set art, drawing or fixing `.aseprite` sprites in Besprited, or building 10-FPS stepped `ParticleHierarchySpec v1.0` spell particle effects.

A spell or hero power may have both a card illustration and an independent cast effect. Generate its requested illustration through the sprite workflow. For cast motion, use Stage 4. The card face shows its assigned illustration when present and previews the particle effect otherwise. For a hero, minion or equipment sprite, pass its project `cardKey` to the sprite tool.

For hand drawing, edits, or critique of an existing sprite in Besprited, go directly to Stage 3—use art generation or Ideogram 4 / 4.6 first only when a fresh pose, prop study, or visual reference helps clarify the design.

## Reference Files
- [references/cv3-caption-guide.md](references/cv3-caption-guide.md) — Exact `-cv3` training distribution prompt grammar (Zero Body Hex Spam, 1px `#21215c` outline, natural-English 3-step color ramps, top-left lighting, artist styles).
- [references/besprited-drawing.md](references/besprited-drawing.md) — Dinky Diner's 6-stage Derek Yu + `8x` Besprited MCP small-pixel-art pipeline (outlines -> jaggies & junctions -> flat fills -> form shading -> sel-out interior outlines -> palette & multi-scale sign-off).
- [references/besprited-dimetric.md](references/besprited-dimetric.md) — `1x1` pencil work and `2:1` dimetric projection rules.
- [references/particle-hierarchy-spec.json](references/particle-hierarchy-spec.json) — Canonical 50-PPU, 10-FPS stepped `ParticleHierarchySpec v1.0` Cast/Missile/Hit template.

## Ordered Tool-Call Sequence

### Stage 1: Visual Grounding & Concept Reference Creation (Search, Flux3-Pixel, Ideogram 4, or Ideogram 4.6)
Decide whether you need a visual reference before generating or drawing:
1. **Real-World & Corpus Grounding (`search_reference_art` / `autoGroundReference: true`)**:
   - When depicting a real-world creature, costume, weapon, prop, or material, call `search_reference_art({ query: "<concrete subject>", source: "auto", view })` or pass `autoGroundReference: true` on `generate_card_art_variations`.
   - Retrieves open-licensed real-world references (Wikimedia Commons & Openverse) plus canonical sprites from the 693-sprite Spellsource corpus, conditioning `ReferenceMultiLatent` (`ref0` prop + `ref1` style).
2. **Non-Pixel-Art Concept Studies & Reference Edits (`Ideogram 4` & `Ideogram 4.6` via `run_comfy_workflow`)**:
   - When designing a novel character, complex silhouette, prop interaction, or pose refactor where a clean painted/illustrated concept study helps before pixel construction (or to condition pixel generation), activate `author-comfyui-workflows` / call `run_comfy_workflow`:
     - **Ideogram 4 (`workflow: "ideogram-4"`)**: Non-pixel-art text-to-image (`T2I`) concept creation with structured composition, pose, and lighting control.
     - **Ideogram 4.6 (`workflow: "ideogram-4.6"` or `"ideogram-4.6-edit"`)**: Plain-language MagicPrompt T2I (`"ideogram-4.6"`) or **reference + T2I edits** (`"ideogram-4.6-edit"` with `images: { source: "<badge-or-attached-or-url>" }`) to adjust pose, costume, expression, or props on an existing reference while keeping character identity.
   - **Non-Negotiable Rule**: **NEVER** downscale, trace, quantize, or threshold an Ideogram / concept image into production pixels! Use the concept purely as a visual composition & proportion guide (or pass its private URL as `referenceUrl` to `generate_card_art_variations`), then construct/refine crisp native `1x1` pixels in Besprited.

### Stage 2: In-Distribution `-cv3` Pixel Generation (Parallel GPU Dispatch)
When generating pixel-art variations (`generate_card_art_variations`) or set art (`generate_card_set_art`), write each `brief` per [references/cv3-caption-guide.md](references/cv3-caption-guide.md):
1. **Zero `#RRGGBB` hex codes on body/material colors** — write material colors in natural English (`seafoam-teal`, `warm honey-gold`, `deep plum-indigo`, `bright scarlet`); only the single exterior outline hex `1-pixel #21215c deep indigo outline` is allowed.
2. **Spellsource Core Craft**: Stocky 2.5–3-head proportions, pupil-less `1x2` dark vertical eye bars, flat 3-step top-left cel shading, hard binary alpha, zero anti-aliasing, ASCII `x` dimensions (`64x64-pixel sprite, drawn 512x512 px at 8x scale`), and `view: "front-facing"` (portraits) or `"2:1 dimetric"` (battlefield).
3. **Parallel Kueue Fan-Out**: Both `generate_card_art_variations` (`batchSize > 1`) and `generate_card_set_art` automatically fan out parallel ComfyUI jobs across Kueue GPU workers—do not serialize single-variation calls in a manual loop when `batchSize` or `generate_card_set_art` can batch them in one call.
4. **Assignment**: Propose or apply assignments via `upsert_cards` (`cards: [{ cardKey, assignBadgeOrArtHash: "A2" }]`); unconfirmed assignments appear in the conversation's **Pending Changes** drawer so the designer can publish individually or **Publish All**.

### Stage 3: Zero-Token Sandbox Besprited Import, `besprited_lua` Scripting & Dinky Diner 6-Stage `8x` Pipeline
Read [references/besprited-drawing.md](references/besprited-drawing.md) before drawing or editing in Besprited. On the first Besprited MCP call in a turn, Workshop automatically attaches the chrome-free multi-tab Besprited canvas viewer at `8x` default zoom (and relocates it to your latest Besprited step, with `8x` step previews up to `1024x1024`, animated WebP stroke diffs, and an Edit/Save/Cancel tray for the designer). At Spellsource's sprite resolutions (`<= 128x128`, where a `128x128` sprite at `8x` is `1024x1024` and a `64x64` sprite at `8x` is `512x512`), **do not chunk or tile `8x` scale sub-region slices**—every Besprited step attaches the **full unchunked `8x` nearest-neighbor sprite PNG (up to `1024x1024`)** (plus a full unchunked `8x` magenta changed-pixel diff PNG on `besprited_lua` and `besprited_preview_patch`) directly into your vision context so you see the entire sprite at `8x` across multi-step drawing while always writing coordinates in native `1x` pixels.

1. **Zero-Token Open / Create**:
   - Import an existing badge/card/reference into `/workspace/artifacts/<cardKey>.aseprite` via `edit_aseprite_asset` with `operation: "besprited_open"` and `opArguments: { source: "A1", layerPreset: "derek_yu", connectWidget: true }` (or `operation: "besprited_create"` with `{ width: 64, height: 64, frames: 1, layerPreset: "derek_yu", connectWidget: true }` when drawing a clean small sprite from scratch using an Ideogram/grounded reference as visual guide).
2. **Choose Between `besprited_lua` Scripting and Direct `1x1` MCP Tools Per Step**:
   - **Lua 5.4 Live-Document Scripting (`operation: "besprited_lua"`)**: Use `besprited_lua` (`opArguments: { source: "...", params?: { ... }, frame?: 0, layer?: 0, expectedRevision?: <rev>, save?: true }`) for structured multi-pixel passes—creating layers/groups/frames/tags/palettes, clearing or scanning cels (`im:pixels()`, `im:getPixel`, `im:drawPixel`, `im:shrinkBounds()`), procedural curves/ramps, or selective outline recoloring (`app.activeSprite`, `app.activeImage`, `app.params`, `app.pixelColor`, `Color`, `Point`, `Rectangle`, `Image`, `print`). Each `besprited_lua` run executes as **one undoable native transaction** that syncs live to the connected browser editor and returns `stdout`, `revision`, the `8x` composite PNG, and the `8x` magenta changed-pixel diff PNG. Note: MCP `frame`/`layer` arguments are `0`-based while Lua `s.frames[i]` / `s.layers[i]` tables are `1`-based, and `cel.image` coordinates are cel-local (`x - cel.position.x`, `y - cel.position.y`).
   - **Direct `1x1` Guarded MCP Tools**: Use `besprited_audit_outlines`, `besprited_inspect_fills`, `besprited_probe_pixels`, `besprited_validate_groups`, `besprited_capture` (full unchunked `8x` up to `1024x1024`—never chunk `8x` sub-slices for `<= 128x128` sprites), `besprited_preview_patch` -> `besprited_paint`, and `besprited_undo` for surgical `1x1` pixel tweaks and mechanical audits. Pass the returned `revision` as `expectedRevision` on subsequent edits.
3. **Execute the Strict 6-Stage Dinky Diner Small-Pixel-Art Order at `8x` Vision** (never skip ahead to fills/shading while line art lacks interior form structure or has outline jaggies!):
   - **Pass 1 — Full Structural Line Art First (`Outline` + `Interior outlines`)**: Draw a **complete readable line drawing** — BOTH the exterior `#21215c` contour **and** all primary interior structural seams (head/hood opening, face/eyes, held props & hands, collar/shoulders, sleeves/arms, coat lapels/belt, legs/boots) with monotonic curve run-length easing (`5 -> 3 -> 2 -> 1 -> 1 -> 2 -> 3 -> 5`) and diagonal corner turns (no `2x2` L-elbows). **Never** draw only a hollow outer perimeter scanline hull! Only omit micro-clutter (tiny finger gaps, cloth weave). Pass the **Uncolored Line-Art Test** at `8x` before painting fills.
   - **Pass 2 — Fix Jaggies & T/X Junctions (`besprited_audit_outlines` + `besprited_probe_pixels`)**: Audit `Outline` (and `Interior outlines`) at `zoom: 8` until `blocks2x2 == 0, blocks3x2 == 0, blocks2x3 == 0`. Probe T/Y/X junctions so shared elbows keep only **one** pixel.
   - **Pass 3 — Region-Bounded Flat Fills (`Fill` + `besprited_inspect_fills`)**: Paint solid basecoats **by anatomical and garment region** bounded by your Pass 1 line drawing (never flat horizontal `y`-band stripes across an empty hull!), extending fills underneath every outline pixel; verify `enclosedHoles == 0` and `straySmallFills == 0`.
   - **Pass 4 — Form Shading & Volume (`Shading`)**: Light consistently from the **top-left**. Use 2 tones on small/thin planes and 3 tones only on rounded volumes where the midtone reads as a continuous plane at `1x` (no 1px concentric pillow-banding, no `2x2` square glint blobs, curve shadows with cross-sections).
   - **Pass 5 — Interior Outline Colors / Sel-Out (`Interior outlines` + `besprited_validate_groups`)**: Recolor the interior structural sketch lines drawn in Pass 1 (seams, folds, lapels, rims, props) to a darker shade from each material's own ramp—preserving crisp structural linework without harsh `#21215c` exterior ink slicing across lit interior forms.
   - **Pass 6 — Guarded Preview, Atomic Paint & Multi-Scale Sign-Off (`besprited_preview_patch` -> `besprited_paint` -> `besprited_save`)**: Preview every non-trivial batch at `zoom: 8`, commit via `previewId`, inspect both `8x` (pixel grid) and `1x` (value grouping & squint readability), and save (`besprited_save`).

### Stage 4: Stepped 10-FPS Spell Particle Effects & Live WebGL Battlefield View
Activate `author-particle-effects` and call `build_spell_vfx` for cast, projectile, impact, nova, and persistent status VFX (`ParticleHierarchySpec v1.0`, `10 FPS` stepped, `50 PPU`, supports multi-frame `.aseprite` inline animations). Workshop automatically visualizes the resulting particle effect on the live Unity WebGL battlefield canvas.
