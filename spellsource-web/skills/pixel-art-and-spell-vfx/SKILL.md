---
name: pixel-art-and-spell-vfx
description: >-
  Generate in-distribution -cv3 Spellsource pixel-art sprites via Krea 2 (`krea2-sprites-s8-fit` step 35761) in normal `t2i` or explicit `ref+t2i`, create or
  edit non-pixel-art concept studies via Ideogram 4 (T2I) and Ideogram 4.6 (ref + T2I edits), chain
  explicit `referenceBadge` / `referenceUrl` conditioning, draw or refine pixel art in Besprited MCP following the
  Dinky Diner / Derek Yu craft pipeline (full exterior + interior 1x1 line-art sketch -> jaggies &
  junctions -> region-bounded flat fills -> top-left form shading -> sel-out interior seams -> 8x + 1x
  sign-off), and author 10-FPS stepped ParticleHierarchySpec v1.0 spell VFX for live Unity WebGL preview.
  Activate whenever generating, drawing, critiquing, or editing card pixel art, sprites, or spell VFX.
---

# Spellsource Pixel Art, Concept References, Besprited Drawing & Spell VFX

Follow this workflow whenever generating card art variations, batch-generating set art, drawing or refining `.aseprite` sprites in Besprited, or authoring 10-FPS stepped `ParticleHierarchySpec v1.0` spell VFX.

A spell or hero power may have both a card illustration and an independent cast effect. Generate its illustration through the sprite workflow and its cast motion through Stage 4. For a hero, minion, or equipment sprite, pass its project `cardKey` to the sprite tool.

For hand drawing, edits, or critique of an existing sprite in Besprited, read [references/besprited-drawing.md](references/besprited-drawing.md) and go directly to Stage 3—use art generation or Ideogram 4 / 4.6 first only when a fresh pose, prop study, or visual reference helps settle the design.

## Reference Files
- [references/besprited-drawing.md](references/besprited-drawing.md) — Required before using Besprited: Dinky Diner / Derek Yu `1x1` pixel-art drawing craft, full exterior + interior line-art sketch rules, anti-blob bans, uncolored line-art gate, region-bounded fills, directional shading, sel-out, and `besprited_lua` scope.
- [references/cv3-caption-guide.md](references/cv3-caption-guide.md) — Exact `-cv3` training distribution prompt grammar (Zero Body Hex Spam, 1px `#21215c` deep indigo outline, natural-English 3-step color ramps, top-left lighting).
- [references/besprited-dimetric.md](references/besprited-dimetric.md) — `1x1` pencil runs and `2:1` dimetric projection rules.
- [references/particle-hierarchy-spec.json](references/particle-hierarchy-spec.json) — Canonical 50-PPU, 10-FPS stepped `ParticleHierarchySpec v1.0` Cast/Missile/Hit template.

---

## Stage 1: Visual Grounding & Concept Studies (Optional Reference Before Pixels)

1. **Real-World & Corpus Grounding (`search_reference_art` / `autoGroundReference: true`)**:
   - For real-world creatures, costumes, weapons, props, or materials, call `search_reference_art({ query: "<concrete subject>", source: "auto", view })` or pass `autoGroundReference: true` on `generate_card_art_variations`.
   - Retrieves open-licensed photo references or canonical sprites from the Spellsource corpus to condition Krea 2 via `TextEncodeQwenImageEditPlus` (`ref+t2i`).
2. **Non-Pixel-Art Concept Studies (`Ideogram 4` & `Ideogram 4.6` via `run_comfy_workflow`)**:
   - When a novel character, complex silhouette, prop interaction, or pose change benefits from an illustrated concept study first, activate `author-comfyui-workflows` and run:
     - `workflow: "ideogram-4"` — structured JSON T2I concept art with layout and lighting control.
     - `workflow: "ideogram-4.6"` or `"ideogram-4.6-edit"` — plain-language concept art or reference+T2I edits (`images: { source: "<badge-or-url>" }`) to adjust pose, costume, or props while keeping identity.
   - **Never downscale, trace, quantize, or threshold a concept image into production pixels.** Use it strictly as a visual composition guide (or as `referenceUrl` into `generate_card_art_variations`), then draw or refine native `1x1` pixels in Besprited.

---

## Stage 2: In-Distribution `-cv3` Pixel Generation

When generating sprite variations (`generate_card_art_variations`) or set art (`generate_card_set_art`), follow [references/cv3-caption-guide.md](references/cv3-caption-guide.md):
0. **`t2i` vs explicit `ref+t2i`**: Call `generate_card_art_variations` with no reference for normal `t2i` (`CLIPTextEncode` at `544x544`), or pass an explicit reference (`referenceBadge`, `referenceUrl`, or `autoGroundReference: true`) for `ref+t2i` (`TextEncodeQwenImageEditPlus` at `544x544`, no `vae`). Implicit style sheets and chat attachments are not used.
1. **Zero Body Hex Spam**: Describe material colors in natural English (`seafoam-teal`, `warm honey-gold`, `deep plum-indigo`, `bright scarlet`); only the exterior outline hex `1-pixel #21215c deep indigo outline` is allowed.
2. **Spellsource Craft**: Stocky 2.5–3-head proportions, pupil-less `1x2` dark vertical eye bars, flat 3-step top-left cel shading, hard binary alpha, zero anti-aliasing, ASCII `x` dimensions (`64x64-pixel sprite, drawn 544x544 px at 8x scale` — 68x68 cells with a 2-cell border margin), and `view: "front-facing"` (portraits) or `"2:1 dimetric"` (battlefield).
3. **Parallel Kueue Dispatch**: Use `batchSize > 1` on `generate_card_art_variations` or `generate_card_set_art` so Kueue fans out GPU jobs in parallel instead of serializing single calls.
4. **Assignment**: Propose or apply assignments via `upsert_cards` (`cards: [{ cardKey, assignBadgeOrArtHash: "A2" }]`); unconfirmed changes queue in the **Pending Changes** sidebar so the designer can publish individually or **Publish All**.

---

## Stage 3: Drawing & Refining Pixel Art in Besprited

**Read [references/besprited-drawing.md](references/besprited-drawing.md) before calling `edit_aseprite_asset`.**

On your first Besprited call in a turn, Workshop opens and connects the live chrome-free Besprited viewer at `8x` zoom (and keeps it synced across every step). At Spellsource sprite resolutions (`<= 128x128`, where `64x64` at `8x` is `512x512` and `128x128` at `8x` is `1024x1024`), **never chunk or tile `8x` sub-region slices**—every Besprited step attaches the **full unchunked `8x` nearest-neighbor PNG (up to `1024x1024`)** plus a full `8x` magenta changed-pixel diff PNG directly into your vision context. Always inspect the returned image before issuing the next edit, and pass the returned `revision` as `expectedRevision`.

### Fix Generated Art First — Don't Redraw Worse From Scratch
- **Prefer fixing the generated `-cv3` sprite (default)**: Generated `-cv3` sprites already have strong pose, proportions, anatomy, and shading that usually beat a full scratch hand-redraw. Open the generated sprite (`besprited_open` with `source: "A1"`, `layerPreset: "derek_yu"`, `connectWidget: true`), **keep `"Generated base"` visible**, check `"Notes"` for human annotations first, inspect specific defects at `8x` and `1x` (jaggies, mushy `1x2` eyes, muddy props, stray pixels, harsh interior outlines, uneven boots), and paint **surgical `1x1` fixes directly on `"Generated base"` or thin local fix layers**. **Do not hide `"Generated base"` and hand-plot a whole character from scratch** unless the designer explicitly asks to draw from scratch.
- **For major pose, camera-angle, or style changes** (e.g. turning 3/4 left, switching to a sharper angular style, or changing how a prop is held): **Generate a new `-cv3` candidate first** (via `generate_card_art_variations` with `referenceBadge`/`referenceUrl`, or `ideogram-4.6-edit` → `krea2-pixel-ref`), then open the best generated candidate in Besprited to polish its pixels cleanly.
- **Drawing from scratch (`besprited_create` or explicit scratch request)**: Follow the strict 5-pass craft order below and **never skip ahead to color before the monochrome line drawing reads cleanly**.

### Strict Craft Order (Dinky Diner + Derek Yu)
1. **Complete `1x1` Structural Line Drawing First (`Outline` + `Interior outlines`)**:
   - Draw BOTH the exterior `#21215c` contour **and** every primary interior structural seam: head/hood/helmet opening, face and `1x2` eyes, hands and held props (drawn in front, occluding lines behind them), collar/shoulders, sleeve and arm edges, coat lapels/opening, belt/waist, legs, and boots.
   - Place deliberate `1x1` runs with `besprited_preview_patch` -> `besprited_paint`: horizontal, vertical, or `2:1` dimetric straight edges, monotonic curve easing (`5 -> 3 -> 2 -> 1 -> 1 -> 2 -> 3 -> 5`), and diagonal `1px` corner turns (zero `2x2` L-elbows).
   - **BANNED**: Never generate contours with Lua scanline span tables (`rows='x1:x2 ...'`), mathematical ellipses/SDFs, or rasterized paths, and never draw only a hollow outer perimeter hull with an empty interior.
2. **Clean Jaggies & Junctions — Uncolored Line-Art Gate (`besprited_audit_outlines` + `besprited_probe_pixels`)**:
   - Audit linework at `zoom: 8` until `blocks2x2 == 0, blocks3x2 == 0, blocks2x3 == 0`. Probe T/Y/X junctions and keep only **one** ink pixel at each shared elbow.
   - Walk every curve visually at `8x` (catching `3-1-2` stair-step kinks) and check `1x` readability. Every anatomical part, face, prop, and garment seam must read cleanly in monochrome line art **before painting a single fill pixel**. When collaborating step-by-step on a new or redesigned asset, show the clean line drawing before filling.
3. **Region-Bounded Flat Fills (`Fill` + `besprited_inspect_fills`)**:
   - Fill each distinct anatomical and garment region separately inside your closed line drawing, extending fills underneath every outline pixel so recoloring seams never opens pinholes. Verify `enclosedHoles == 0` and `straySmallFills == 0`.
   - **BANNED**: Never flood an outer hull with horizontal `y`-band color stripes.
4. **Directional Top-Left Form Shading (`Shading`)**:
   - Light consistently from the upper-left. Use 2 tones on narrow/thin planes and 3 tones only on broad rounded volumes where the midtone reads as a continuous plane at `1x` (squint test). Curve shadow boundaries with 3D cross-sections; zero pillow shading, zero `2x2` square specular blobs.
5. **Selective Interior Outlines — Sel-Out (`Interior outlines` + `besprited_validate_groups`)**:
   - Keep `#21215c` on the outer silhouette and major foreground-over-background overlaps. Recolor interior structural seams to a darker shade of each material's own ramp (never harsh `#21215c` slicing across lit interior cloth or skin).
6. **Utility `besprited_lua`, Multi-Scale Sign-Off & Save**:
   - Reserve `besprited_lua` strictly for layer/frame/palette setup, mirroring a clean hand-placed quadrant, sel-out interior outline recoloring, seeded fills inside an already-approved closed line drawing, and multi-frame animation wiring (keeping every frame on the fixed full canvas so the 50-PPU foot pivot never jumps).
   - If a pass reads poorly, call `besprited_undo` cleanly instead of painting cover-ups. Inspect both `8x` and `1x` native readability, then call `besprited_save`.

---

## Stage 4: Stepped 10-FPS Spell Particle Effects & Live WebGL Preview

Activate `author-particle-effects` and call `build_spell_vfx` for cast, projectile, impact, nova, and persistent status VFX (`ParticleHierarchySpec v1.0`, `10 FPS` stepped, `50 PPU`, supporting multi-frame `.aseprite` animations). Workshop renders the effect directly on the live Unity WebGL battlefield preview.

---

## Stage 5: Flexible Card Layouts, Distinct Card vs. Battlefield Sprites & Flip Overrides

`cardDesc.art` supports full card-face customization and separate battlefield presentation across Unity, server, and web renders:

- **Distinct card vs. battlefield sprites**:
  - `art.sprite`: default fallback sprite for both card face and battlefield.
  - `art.cardSprite`: card-face-only sprite (`upsert_cards` with `artSlot: "cardSprite"`). Especially useful for spells that display an illustrated card portrait while casting a separate `particleHierarchyJson` / `spell` VFX on the battlefield.
  - `art.battlefieldSprite`: battlefield-only sprite (`upsert_cards` with `artSlot: "battlefieldSprite"`), e.g., a compact 2:1 dimetric battlefield figure paired with a different card illustration.
- **Explicit flip overrides (`flipX`, `flipY`, `overrideFlip`)**:
  - Any sprite (`sprite`, `cardSprite`, `battlefieldSprite`) accepts `{ named, pivot, flipX, flipY, overrideFlip: true }` (or `flipOverride` in `upsert_cards`). When `overrideFlip: true`, Unity applies `flipX`/`flipY` directly on the battlefield `SpriteRenderer` (and card `Image`) instead of the prefab's default facing.
- **Flexible whole-card layout & visibility (`art.cardLayoutJson`)**:
  - JSON string controlling card dimensions, full-art mode, and per-slot or per-hierarchy-path `RectTransform` / `TMP_Text` / `CardIconTrayLayout` overrides:
    - `cardSize: { width, height }` (`32..512`, default `124x190`) — resizes the card face and Unity capture canvas with crisp integer pixel pitch.
    - `fullArt: true` — stretches the card sprite full-bleed across the card, disables `artMask` clipping, and hides `frame` and `spriteShadow`.
    - `showSpellEffectOnCard: true | false` — explicitly force or suppress particle portrait preview on spell cards.
    - `hide: [...]` — omit any semantic slot (`title`, `description`, `descriptionBacking`, `manaCost`, `attack`, `health`, `armor`, `tribe`, `iconTray`, `rarity`, `frame`, `spriteShadow`, `cardTypeBadge`, `spellEffect`) or arbitrary Unity child path/name (great for custom-drawn title/description baked into full-card art).
    - `elements: { "<slotOrPath>": { visible, anchorMin, anchorMax, pivot, anchoredPosition, sizeDelta, scale, rotationZ, fontSize, autoSize, fontSizeMin, fontSizeMax, alignment, color, text, spacing, padding, preserveAspect, clipToArtMask, siblingIndex } }`.
