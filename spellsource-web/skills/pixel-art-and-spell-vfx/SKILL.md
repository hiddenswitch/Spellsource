---
name: pixel-art-and-spell-vfx
description: >-
  Generate in-distribution -cv3 Spellsource pixel-art sprites via Flux3/Qwen LoRA diffusion, chain
  referenceBadge and style-sheet conditioning, draw or critique sprites from references through Besprited MCP,
  edit .aseprite 1.3 layers and 50-PPU bottom-center pivots,
  and author 10-FPS stepped ParticleHierarchySpec v1.0 spell VFX for live Unity WebGL preview.
  Activate whenever generating or refining card pixel art, editing sprites, or building spell particle effects.
---

# Spellsource `-cv3` Pixel Art, Besprited Editing & Stepped Spell VFX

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

### Stage 2: Grounding Reference Retrieval & Badged Variation Generation
1. **Automatic Reference Art Grounding (`search_reference_art` & `autoGroundReference`)**:
   - When the subject depicts a real-world creature, garment, weapon, prop, or architectural form (or needs Spellsource pixel-art style anchoring), retrieve visual grounding first via `search_reference_art({ query: "<concrete subject>", source: "auto", view })` **or** pass `autoGroundReference: true` (and optional `groundingQuery`) directly on `generate_card_art_variations`.
   - `search_reference_art` retrieves open-licensed real-world visual references (Wikimedia Commons & Openverse, stored privately in the designer's workspace) plus matching canonical sprites from the 693-sprite Spellsource pixel-art corpus, attaching PNGs for vision inspection and conditioning `ReferenceMultiLatent` (`ref0` substance/prop + `ref1` style) with explicit `"Use the first image as the prop reference. Use the second image as the style reference."` instructions.
2. **Single Card Exploration**:
   - Call `generate_card_art_variations` (e.g. `batchSize: 2`, `autoGroundReference: true` or `referenceUrl` / `referenceBadge`). It dispatches `flux3-workflow.json` (`flux3-image-klein-int8-convrot` + `flux3-pixel-v56` LoRA + `qwen3vl_4b` + `PixelArtFixSprite` at `8x` scale) and keeps proposals in private conversation history under variation badges (`A1..An`, `B1..Bn`).
   - For iterative pose/palette consistency, pass `referenceBadge` (e.g., `"A2"`) so ComfyUI `ReferenceMultiLatent` conditions on the prior sprite!
3. **Multi-Card Set Cohesion**:
   - Call `generate_card_set_art` with the same class color ramp and material motifs in each `cards[].brief` for consistency across the set.
4. **Bind Chosen Badge to Card**:
   - Wait for the designer to request assignment and identify the destination. Use `upsert_cards` with `cards: [{ cardKey, assignBadgeOrArtHash: "A2" }]`. For an explicit request to save an image independently, call `save_generated_art` with its badge or private URL and filename.

### Stage 3: Zero-Token Sandbox `.aseprite` Import, Live Browser Widget & Derek Yu `8x` Besprited Refinement
For live drawing, fixing generated sprites, multi-frame sprite animations, or pixel critique, read [Drawing from references in Besprited](references/besprited-drawing.md) (distilling Derek Yu's pixel-art steps with `8x` nearest-neighbor vision inspection). For props, scenes, or projected ground markings, also read [1x1 pencil work and 2:1 dimetric construction](references/besprited-dimetric.md).

Follow the 6-step zero-token-burn sandbox Besprited loop via `edit_aseprite_asset`:
1. **Generate Starting Art**: Generate variations (`A1..An`) with `generate_card_art_variations` (using `autoGroundReference: true` or `search_reference_art`).
2. **Zero-Token-Burn `.aseprite` Import + Sandbox Backend + Live Browser Widget**:
   - Never burn tokens writing Python scripts or raw pixel arrays just to create an `.aseprite` file!
   - Call `edit_aseprite_asset` with `operation: "besprited_open"` and `opArguments: { source: "A1", layerPreset: "derek_yu", connectWidget: true }` (or `gridCols` / `gridRows` / `frameDurationMs` for multi-frame animation sheets, or `operation: "besprited_create"` with `{ width, height, frames, layerPreset: "derek_yu", connectWidget: true }` for scratch animations).
   - This converts the PNG server-side into `/workspace/artifacts/<cardKey>.aseprite` (with `"Generated base"`, `"Fill"`, `"Shading"`, `"Outline"`, and hidden `"Notes"` layers + 50-PPU foot pivot slice), starts `besprited-document-server` inside the code execution sandbox, and returns a live `BespritedSharedWidget` in the Workshop chat connected over WebSocket to that sandbox backend!
3. **Inspect at `8x` Nearest-Neighbor Vision Scale (`zoom: 8`)**:
   - Vision models misread raw `1x` `32x32`–`64x64` sprites. Always inspect with `operation: "besprited_capture_region"` (`opArguments: { zoom: 8 }`, default `8x` nearest-neighbor sheet while all `(x, y)` coordinates remain native `1x`!), `besprited_list_layers`, `besprited_audit_outlines`, `besprited_inspect_fills`, and `besprited_probe_pixels`.
4. **Derek Yu Refinement Loop (`besprited_preview_patch` -> `besprited_paint`)**:
   - Fix generated-art defects systematically: smooth contour stair-step run lengths (removing `2x2` corner L-blocks/jaggies), separate touching silhouette shapes with 1px gaps or value jumps, merge noisy generated shades into crisp 3-step top-left cel-shaded planes (replacing concentric pillow shading), and apply `#21215c` perimeter + selective outline (`sel-out`) on interior seams.
   - Preview each localized pass at `8x` (`BEFORE | AFTER | DIFF`) via `operation: "besprited_preview_patch"` (`opArguments: { layerPath: "Outline", pixels: [...] }`), inspect the returned `8x` sheet, and commit the exact reviewed patch via `operation: "besprited_paint"` (`opArguments: { previewId }`). Use `besprited_undo` / `besprited_redo` for atomic rollback, `besprited_structure` (`insert-frame`, `duplicate-frame`) for animations, and `besprited_save` to persist to `/workspace/artifacts/`.

### Stage 4: Design and review the spell effect

Activate `author-particle-effects` for source, flight, impact and persistent status art. Its build examples use the registered tool schema, the original animation sheets and the approved AGY battlefield capture.

For previous artwork or a reference attachment, use `search_workshop_artifacts` followed by `read_workshop_artifact` with the pinned message, tool call and artifact IDs. Use includeImage to inspect original protected pixels or materialize to get the mounted workspace path. Original uploads live under /workspace/uploads and exported art under /workspace/artifacts.
