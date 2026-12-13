---
name: pixel-art-and-spell-vfx
description: >-
  Generate in-distribution -cv3 Spellsource pixel-art sprites via Flux3/Qwen LoRA diffusion, chain
  referenceBadge and style-sheet conditioning, draw or critique sprites from references through Besprited MCP,
  edit .aseprite 1.3 layers and 50-PPU bottom-center pivots,
  and author 10-FPS stepped ParticleHierarchySpec v1.0 spell VFX for live Unity WebGL preview.
  Activate whenever generating or refining card pixel art, editing sprites, or building spell particle effects.
---

# Spellsource `-cv3` Pixel Art, Aseprite Editing & Stepped Spell VFX

Follow this workflow whenever generating card art variations, batch-generating cohesive set art, touching up `.aseprite` sprites, or building 10-FPS stepped `ParticleHierarchySpec v1.0` spell particle effects.

A spell or hero power may have both a card illustration and an independent cast effect. Generate its requested illustration through the sprite workflow. For cast motion, use Stage 4. The card face shows its assigned illustration when present and previews the particle effect otherwise. For a hero, minion or equipment sprite, pass its project `cardKey` to the sprite tool. Sprite generation sends a matching matte to Trainer’s native measured-grid snap and background keyer.

For hand drawing, edits or critique in Besprited, go directly to Stage 3. Keep the existing document and any supplied reference. Generate variations only when requested.

## Reference Files
- `references/cv3-caption-guide.md` — Exact `-cv3` training distribution prompt grammar (zero body hex spam, 1px `#21215c` outline, natural-English 3-step color ramps, top-left lighting, artist styles).
- `references/particle-hierarchy-spec.json` — Canonical 50-PPU, 10-FPS stepped `ParticleHierarchySpec v1.0` Cast/Missile/Hit template.

## Ordered Tool-Call Sequence

### Stage 1: Craft In-Distribution `-cv3` Prompts (Zero Body Hex Spam!)
Before calling `generate_card_art_variations` or `generate_card_set_art`, write each `brief` using the [caption guide](references/cv3-caption-guide.md).
For generated card illustrations, use a generation canvas of at least `512x512`. Keep the target native pixel grid unchanged through snap and cleanup. Avoid solid black outlines.

1. **Zero `#RRGGBB` hex codes on body/material colors**:
   - Write all skin, armor, cloth, magic, and prop colors in vivid natural English (`seafoam-teal`, `warm honey-gold`, `deep plum-indigo`, `pale cream`, `bright scarlet`).
   - Only **one** outline hex is allowed: `a 1-pixel #21215c deep indigo outline around the whole silhouette and along its major seams`.
2. **Spellsource Core Anatomy & Craft**:
   - Stocky 2.5–3-head proportions, pupil-less `1x2` dark vertical eye bars (unless another trained `-cv3` artist style such as Paul Robertson or Nolan Fabricius is explicitly requested), flat 3-step cel shading lit from the **top-left**, hard binary alpha, zero anti-aliasing or soft gradients, and ASCII `x` dimensions (`64x64-pixel sprite, drawn 512x512 px at 8x scale`).
3. **Projection & Background**:
   - Use `view: "front-facing"` for portraits or `view: "2:1 dimetric"` for the battlefield. Describe a three-quarter pose in the brief.

### Stage 2: Generate Badged Variations & Reference Conditioning
1. **Single Card Exploration**:
   - Call `generate_card_art_variations` (e.g. `batchSize: 2`). It dispatches `flux3-workflow.json` (`flux3-image-klein-int8-convrot` + `flux3-pixel-v56` LoRA + `qwen3vl_4b` + `PixelArtFixSprite` at `8x` scale), keeps proposals in private conversation history under variation badges (`A1..An`, `B1..Bn`).
   - For iterative pose/palette consistency, pass `referenceBadge` (e.g., `"A2"`) so ComfyUI `ReferenceMultiLatent` conditions on the prior sprite!
2. **Multi-Card Set Cohesion**:
   - Call `generate_card_set_art` with the same class color ramp and material motifs in each `cards[].brief` for consistency across the set.
3. **Bind Chosen Badge to Card**:
   - Wait for the designer to request assignment and identify the destination. Use `upsert_cards` with `cards: [{ cardKey, assignBadgeOrArtHash: "A2" }]`. For an explicit request to save an image independently, call `save_generated_art` with its badge or private URL and filename.

### Stage 3: Pixel-Perfect `.aseprite` Layer, Outline & 50-PPU Pivot Edits
For live drawing or critique, read [Drawing from references in Besprited](references/besprited-drawing.md). It adapts Derek Yu’s two pixel art tutorials to Spellsource, with runnable MCP examples for capture and paint. For props, scenes or projected ground markings, use [1x1 pencil work and 2:1 dimetric construction](references/besprited-dimetric.md).

With a single document open, call `edit_aseprite_asset` with `operation: "besprited_capture", cardKey: "active", opArguments: {}` before choosing source pixels. For critique alone, stop after inspection. For an edit, send one undoable `besprited_paint` batch at a time and check the returned viewport against the reference. Saving a layered document leaves the card assignment unchanged.

For a separate sandbox file, use `edit_aseprite_asset` with `operation` set to `art_ase_inspect`, `art_ase_apply_ops`, `art_pixel_lint_rules` or `art_ase_export_unity_sheet` as appropriate. Pass the file and operation parameters in `opArguments`. The sandbox supports `draw_pixels`, `replace_color`, `outline_1px`, `set_slice_pivot`, `undo` and `redo` through `art_ase_apply_ops`. Verify the outline, binary alpha and bottom-center foot pivot before exporting at 50 PPU.

### Stage 4: Design and review the spell effect

Activate `author-particle-effects` for source, flight, impact and persistent status art. Its build examples use the registered tool schema, the original animation sheets and the approved AGY battlefield capture.

For previous artwork or a reference attachment, use `search_workshop_artifacts` followed by `read_workshop_artifact` with the pinned message, tool call and artifact IDs. Use includeImage to inspect original protected pixels or materialize to get the mounted workspace path. Original uploads live under /workspace/uploads and exported art under /workspace/artifacts.
