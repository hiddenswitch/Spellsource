---
name: spellsource-art
description: >-
  Unified guide for Spellsource card pixel art, ComfyUI sprite & concept workflows, Besprited pixel
  editing, 10-FPS spell/status VFX, and card art slots. Activate ONCE per thread whenever generating,
  editing, critiquing, or assigning card art, concept studies, or spell VFX.
---

# Spellsource Art, ComfyUI, Besprited & Spell VFX

Combine **ComfyUI** (`run_comfy_workflow` / `inspect_comfy`) for fast sprite & concept generation with **Besprited** (`edit_aseprite_asset`) for surgical `1×1` pixel cleanup and animation cels, and **`build_spell_vfx`** for 10-FPS stepped Unity Shuriken spell/status VFX.

## Reference Files (Read On Demand)
- [references/caption-guide.md](references/caption-guide.md) — Canonical Krea 2 sprite caption grammar (`544×544` default, trained buckets, `t2i` vs `ref+t2i`, real eval examples).
- [references/comfyui-recipes.md](references/comfyui-recipes.md) — Starter presets (`krea2-pixel`, `krea2-pixel-ref`, `flux3-pixel`, `ideogram-4.6`, `ideogram-4.6-edit`, `ideogram-4`, `moss_image-s16-c1024`, `fibo2-s16-c1024`), LoRA/checkpoint overrides, and custom graph rules.
- [references/ideogram-4-prompting.md](references/ideogram-4-prompting.md) — Required JSON caption schema when using `ideogram-4`.
- [references/besprited-drawing.md](references/besprited-drawing.md) — Required before calling `edit_aseprite_asset`: Dinky Diner / Derek Yu `1×1` pixel craft, anti-blob rules, uncolored line-art gate, sel-out, and `besprited_lua` scope.
- [references/besprited-dimetric.md](references/besprited-dimetric.md) — `1×1` pencil runs and `2:1` dimetric projection rules.
- [references/vfx-runtime.md](references/vfx-runtime.md) — Unity Shuriken event/status bindings, bundled `.aseprite` sheets, `build_spell_vfx` clip composition, and filmstrip critique metrics.
- [references/particle-hierarchy-spec.json](references/particle-hierarchy-spec.json) — Canonical 50-PPU, 10-FPS stepped `ParticleHierarchySpec v1.0` template.

## 1. Visual Grounding (Optional)
- For real-world creatures, props, or Spellsource style references, call `search_reference_art({ query, source: "auto", view })`. Pass any returned `artUrl` into `run_comfy_workflow` via `images: { ref0: "<artUrl>" }`.
- For non-pixel concept studies or pose/composition edits, run `run_comfy_workflow({ preset: "ideogram-4.6", prompt: "..." })` (or `"ideogram-4.6-edit"` with `images: { source: "..." }`). Never downscale concept art into production pixels; pass its URL into `krea2-pixel-ref` (`ref+t2i`).

## 2. Sprite & Concept Generation (`run_comfy_workflow` + `inspect_comfy`)
- **Preset mode (shortest path)**: Call `run_comfy_workflow` with `preset` (`"krea2-pixel"` for `t2i`, `"krea2-pixel-ref"` for `ref+t2i` with `images: { ref0: ... }`), your full `prompt` written directly per [references/caption-guide.md](references/caption-guide.md), optional `lora` (defaults to `krea2-sprites-s8-vl-mix-latest.safetensors`), `batchSize` (`1..8`), and **`width`/`height` matched to the creature's in-game size bucket** (`192` tiny/token/item, `352` small 1–3 mana minion, `544` standard minion/hero default, `1024` giant/boss) so sprites stay at consistent pixel pitch! Also pass `backgroundSource` (`"border"` or `"none"`), `backgroundHex` (`"#ff00ff"` or `"#aaff00"`), `projection` (`"orthogonal"` or `"iso_2to1"`), and optional `cardKey`.
- **Discovering checkpoints or custom graphs**: Call `inspect_comfy()` to list installed LoRAs/models and presets; pass `workflow: "<name>"` to inspect a starter graph or `query`/`nodes` to build a custom graph.
- **Assigning art**: `run_comfy_workflow` automatically allocates variation badges (`A1..An`) for `pixel_art` outputs and private URLs for `concept_art`. Assign chosen badges to cards via `upsert_cards` (`cards: [{ cardKey, assignBadgeOrArtHash: "A2" }]`).

## 3. Combining ComfyUI + Besprited (`edit_aseprite_asset`)
Read [references/besprited-drawing.md](references/besprited-drawing.md) before calling `edit_aseprite_asset`.
- **Generate first, refine second**: Generate candidates with `run_comfy_workflow`, inspect them, then open the strongest candidate in Besprited (`besprited_open`, `connectWidget: true`) for surgical `1×1` fixes (anatomy, eyes, outline gaps, stray matte pixels, palette cleanup) or animation frames. For major pose/angle changes, run a new `krea2-pixel-ref` pass instead of redrawing everything by hand.
- **Inspect unchunked `8×` + `1×`**: Never chunk `8×` slices at Spellsource sizes (`≤ 128×128`). Pass the returned `revision` as `expectedRevision`.
- **Drawing from scratch**: Exterior + interior `1×1` linework first → audit (`besprited_audit_outlines`, `besprited_probe_pixels`) → region-bounded flat fills (`besprited_inspect_fills`) → top-left shading → sel-out interior seams → save (`besprited_save`).

## 4. Spell & Status VFX (`build_spell_vfx`)
Read [references/vfx-runtime.md](references/vfx-runtime.md) before authoring VFX.
- Inspect the approved battlefield reference via `inspect_project_and_catalogue({ includeApprovedStatusReference: true, includeAnalytics: false })`.
- Optionally generate private VFX keyframe studies with `run_comfy_workflow`, refine cels in `edit_aseprite_asset`, and compose multi-phase cast/head/wake/hit/aura hierarchies with `build_spell_vfx({ cardKey, effectCategory, previewOnly: true, ... })`.
- Critique the returned 2×4 filmstrip and telemetry (`effectToActorSizeRatio` `0.4–1.6×`, `visibleFlightFrames ≥ 3`, `afterEndOccupiedPixels === 0` for one-shots), iterate until clean, then attach with `previewOnly: false`.

## 5. Card Art Slots & Layout Overrides (`cardDesc.art`)
- `art.sprite` (default), `art.cardSprite` (`artSlot: "cardSprite"`), `art.battlefieldSprite` (`artSlot: "battlefieldSprite"`).
- Flip overrides: `{ named, pivot, flipX, flipY, overrideFlip: true }` (or `flipOverride` in `upsert_cards`).
- `art.cardLayoutJson`: `cardSize: { width, height }` (`32..512`, default `124×190`), `fullArt: true`, `showSpellEffectOnCard`, `hide: [...]`, and per-slot `elements` overrides.
