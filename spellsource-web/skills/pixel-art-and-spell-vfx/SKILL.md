---
name: pixel-art-and-spell-vfx
description: >-
  Generate Spellsource pixel-art sprites with Krea 2 (`krea2-sprites-s8-fit` step 35761) in normal `t2i`
  or explicit `ref+t2i`, refine sprites in Besprited following Dinky Diner / Derek Yu `1x1` pixel craft,
  and author 10-FPS stepped ParticleHierarchySpec v1.0 spell VFX and custom card layouts.
  Activate whenever generating, drawing, critiquing, or editing card pixel art, sprites, or spell VFX.
---

# Spellsource Pixel Art, Besprited Drawing & Spell VFX

## Reference Files (Single Source of Truth)
- [references/caption-guide.md](references/caption-guide.md) — Canonical Krea 2 sprite caption grammar (`544x544` default, trained buckets, `t2i` vs `ref+t2i`, real eval examples).
- [references/besprited-drawing.md](references/besprited-drawing.md) — Required before calling `edit_aseprite_asset`: Dinky Diner / Derek Yu `1x1` craft order, anti-blob rules, uncolored line-art gate, sel-out, and `besprited_lua` scope.
- [references/besprited-dimetric.md](references/besprited-dimetric.md) — `1x1` pencil runs and `2:1` dimetric projection rules.
- [references/particle-hierarchy-spec.json](references/particle-hierarchy-spec.json) — Canonical 50-PPU, 10-FPS stepped `ParticleHierarchySpec v1.0` template.

## Stage 1: Optional Visual Grounding or Concept Study
- For real-world creatures/props, call `search_reference_art({ query, source: "auto", view })` or pass `autoGroundReference: true` to `generate_card_art_variations`.
- For non-pixel concept studies or pose edits, activate `author-comfyui-workflows` (`ideogram-4`, `ideogram-4.6`, `ideogram-4.6-edit`). Never downscale or trace concept art into production pixels; pass its URL as `referenceUrl` into `generate_card_art_variations` (`ref+t2i`).

## Stage 2: Sprite Generation (`generate_card_art_variations` / `generate_card_set_art`)
- Write the full prompt directly using [references/caption-guide.md](references/caption-guide.md) (there is no prompt-enhancement stage).
- Omit references for normal `t2i`; pass `referenceBadge`, `referenceUrl`, or `autoGroundReference: true` for `ref+t2i`.
- Use `batchSize > 1` so Kueue fans out GPU jobs in parallel. Pass `cardKey` for unit, hero, or equipment sprites.
- Assign chosen badges via `upsert_cards` (`cards: [{ cardKey, assignBadgeOrArtHash: "A2" }]`).

## Stage 3: Drawing & Refining in Besprited
Read [references/besprited-drawing.md](references/besprited-drawing.md) before calling `edit_aseprite_asset`.
- **Fix generated art first**: Open the generated sprite (`besprited_open`, `connectWidget: true`), keep `"Generated base"` visible, check `"Notes"`, and paint surgical `1x1` fixes. For major pose/angle changes, generate a new `ref+t2i` candidate first.
- **Inspect unchunked `8x` + `1x`**: Never chunk `8x` slices at Spellsource sizes (`<= 128x128`). Pass the returned `revision` as `expectedRevision`.
- **Drawing from scratch**: Complete exterior + interior `1x1` linework first -> audit jaggies/junctions (`besprited_audit_outlines`, `besprited_probe_pixels`) -> region-bounded flat fills (`besprited_inspect_fills`) -> top-left shading -> sel-out interior seams -> save (`besprited_save`).

## Stage 4: Spell VFX (`build_spell_vfx`)
Activate `author-particle-effects` and call `build_spell_vfx` for 10-FPS stepped `ParticleHierarchySpec v1.0` cast, projectile, impact, nova, and status VFX. A spell or hero power can have both a card illustration and an independent cast effect.

## Stage 5: Card Layouts, Distinct Sprites & Flip Overrides (`cardDesc.art`)
- `art.sprite` (default), `art.cardSprite` (`artSlot: "cardSprite"`), `art.battlefieldSprite` (`artSlot: "battlefieldSprite"`).
- Flip overrides: `{ named, pivot, flipX, flipY, overrideFlip: true }` (or `flipOverride` in `upsert_cards`).
- `art.cardLayoutJson`: `cardSize: { width, height }` (`32..512`, default `124x190`), `fullArt: true`, `showSpellEffectOnCard`, `hide: [...]`, and per-slot `elements` overrides.
