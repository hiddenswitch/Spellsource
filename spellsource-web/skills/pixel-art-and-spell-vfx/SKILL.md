---
name: pixel-art-and-spell-vfx
description: >-
  Generate in-distribution -cv3 Spellsource pixel-art sprites via Flux3/Qwen LoRA diffusion, chain
  referenceBadge and style-sheet conditioning, edit .aseprite 1.3 layers and 50-PPU bottom-center pivots,
  and author 10-FPS stepped ParticleHierarchySpec v1.0 spell VFX for live Unity WebGL preview.
  Activate whenever generating or refining card pixel art, editing sprites, or building spell particle effects.
---

# Spellsource `-cv3` Pixel Art, Aseprite Editing & Stepped Spell VFX

Follow this workflow whenever generating card art variations, batch-generating cohesive set art, touching up `.aseprite` sprites, or building 10-FPS stepped `ParticleHierarchySpec v1.0` spell particle effects.

For spell and hero power artwork, go directly to Stage 4. Choose a particle hierarchy with the requested motion and colors. For a hero, minion or equipment sprite, pass its project `cardKey` to the sprite tool. Sprite generation sends a matching matte to Trainer’s native measured-grid snap and background keyer.

## Required Reference Files
- `references/cv3-caption-guide.md` — Exact `-cv3` training distribution prompt grammar (zero body hex spam, 1px `#21215c` outline, natural-English 3-step color ramps, top-left lighting, artist styles).
- `references/particle-hierarchy-spec.json` — Canonical 50-PPU, 10-FPS stepped `ParticleHierarchySpec v1.0` Cast/Missile/Hit template.

## Ordered Tool-Call Sequence

### Stage 1: Craft In-Distribution `-cv3` Prompts (Zero Body Hex Spam!)
Before calling `generate_card_art_variations` or `generate_card_set_art`, structure every `prompt` according to `references/cv3-caption-guide.md`:
1. **Zero `#RRGGBB` hex codes on body/material colors**:
   - Write all skin, armor, cloth, magic, and prop colors in vivid natural English (`seafoam-teal`, `warm honey-gold`, `deep plum-indigo`, `pale cream`, `bright scarlet`).
   - Only **one** outline hex is allowed: `a 1-pixel #21215c purple-black outline around the whole silhouette and along its major seams`.
2. **Spellsource Core Anatomy & Craft**:
   - Stocky 2.5–3-head proportions, pupil-less `1x2` dark vertical eye bars (unless another trained `-cv3` artist style such as Paul Robertson or Nolan Fabricius is explicitly requested), flat 3-step cel shading lit from the **top-left**, hard binary alpha, zero anti-aliasing or soft gradients, and ASCII `x` dimensions (`48x48-pixel sprite, drawn 384x384 px at 8x scale`).
3. **Projection & Background**:
   - Use `three-quarter view` / `front-facing view` (`dimetricView: false`) for crisp card portraits, or `2:1 dimetric view` (`dimetricView: true`) when matching battlefield isometric projection.

### Stage 2: Generate Badged Variations & Reference Conditioning
1. **Single Card Exploration**:
   - Call `generate_card_art_variations` (`count: 2..4`). It dispatches `flux3-workflow.json` (`flux3-image-klein-int8-convrot` + `flux3-pixel-v56` LoRA + `qwen3vl_4b` + `PixelArtFixSprite` at `8x` scale), stores content-addressed PNGs in `spellsource-art-s3` (`/art/<sha256>.png`), and assigns variation badges (`A1..An`, `B1..Bn`).
   - For iterative pose/palette consistency, pass `referenceBadge` (e.g., `"A2"`) so ComfyUI `ReferenceMultiLatent` conditions on the prior sprite!
2. **Multi-Card Set Cohesion**:
   - Call `generate_card_set_art` with a shared `styleAnchor` (natural-English 3-step class color ramp + material motifs) so every card in a class or encounter shares visual DNA.
3. **Bind Chosen Badge to Card**:
   - Call `upsert_cards` with `artSelections: [{ cardKey, badge: "A2" }]` to commit the selected art hash and preview it inside `<CardAuthoring />`.

### Stage 3: Pixel-Perfect `.aseprite` Layer, Outline & 50-PPU Pivot Edits
When refining pixels, fixing an outline gap, or setting exact battlefield feet pivots:
1. Call `edit_aseprite_asset` (`action: "inspect"` or `"view"`) to render a zoomed pixel-grid + ruler PNG inside the sandbox (`/workspace/art`).
2. Call `edit_aseprite_asset` (`action: "apply_ops"`) to apply transactional `.aseprite 1.3` ops (`draw_pixels`, `replace_color`, `outline_1px` `#21215c`, `set_slice_pivot` at bottom-center feet for 50-PPU dimetric shadows, `undo`/`redo`).
3. Call `edit_aseprite_asset` (`action: "lint"` and `"export_unity_sheet"`) to verify `#21215c` perimeter coverage, zero stray/semi-transparent fringe pixels, and export a 50-PPU `InlineSpriteSheetSpec`.

### Stage 4: Author 10-FPS Stepped `ParticleHierarchySpec v1.0` Spell VFX
When authoring or upgrading a `SPELL` or `HERO_POWER` visual effect:
1. Call `build_spell_vfx` (or `author_art_and_vfx`) with `fps: 10`, `includeCastMissileHit: true` (for targeted/projectile spells) or impact burst (for AoEs), and 3-to-5 natural palette colors matching the spell school.
2. Verify the emitted `webglCommands` (`preview_vfx` / `preview_card`) render at 50 PPU with `Fixed` stepped color gradients in `<VfxAuthoring />` / `<BattlefieldAuthoring />` (matching battlefield `2:1` dimetric scale).
