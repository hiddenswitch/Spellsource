---
name: spellsource-art
description: >-
  Unified guide for Spellsource card pixel art, ComfyUI sprite & concept workflows, Besprited pixel
  editing, scripted Luau spell and status VFX with 12 FPS cels and 60 FPS motion, and card art slots. Activate ONCE per thread whenever generating,
  editing, critiquing, or assigning card art, concept studies, or spell VFX.
---

# Spellsource Art, ComfyUI, Besprited & Spell VFX

Combine **ComfyUI** (`run_comfy_workflow` / `inspect_comfy`) for fast sprite & concept generation with **Besprited** (`edit_aseprite_asset`) for surgical `1×1` pixel cleanup and animation cels, and **`build_spell_vfx`** for Unity Shuriken spell/status VFX with 12 FPS cels and 60 FPS motion.

## Reference Files (Read On Demand)
- [references/caption-guide.md](references/caption-guide.md) — Canonical Krea 2 sprite caption grammar (`544×544` default, trained buckets, `t2i` vs `ref+t2i`, real eval examples).
- [references/comfyui-recipes.md](references/comfyui-recipes.md) — Starter presets (`krea2-pixel`, `krea2-pixel-ref`, `flux3-pixel`, `ideogram-4.6`, `ideogram-4.6-edit`, `ideogram-4`, `moss_image-s16-c1024`, `fibo2-s16-c1024`), LoRA/checkpoint overrides, and custom graph rules.
- [references/ideogram-4-prompting.md](references/ideogram-4-prompting.md) — Required minified JSON caption schema when using `ideogram-4.6` (T2I), `ideogram-4.6-edit` (Edit), or `ideogram-4` (write the JSON directly; no ComfyUI magic-prompt LLM node).
- [references/besprited-drawing.md](references/besprited-drawing.md) — Required before calling `edit_aseprite_asset`: Dinky Diner / Derek Yu `1×1` pixel craft, anti-blob rules, uncolored line-art gate, sel-out, and `besprited_lua` scope.
- [references/besprited-dimetric.md](references/besprited-dimetric.md) — `1×1` pencil runs and `2:1` dimetric projection rules.
- [references/backgrounds.md](references/backgrounds.md) — Battlefield background & tile guide (`960×600` / `1088×640` bleed / `32×16` tiles, flat play zone vs raised perimeter framing, value/saturation budget, textures, and `art.skinOverridesJson` assignment).
- [references/layered-casts.md](references/layered-casts.md) — Four runnable cast → missile → impact studies, small actor variants, and ideas for mixing sprite families.
- [references/vfx-runtime.md](references/vfx-runtime.md) — Unity Shuriken, native-pitch lint, editable fragments, sandbox review, `build_spell_vfx` clip composition, and filmstrip critique metrics.
- [references/particle-hierarchy-spec.json](references/particle-hierarchy-spec.json) — Playable 50-PPU `ParticleHierarchySpec v1.0` example with a diagonal strike and three hand-drawn fragment cels.

## 1. Visual Grounding (Optional)
- For real-world creatures, props, or Spellsource style references, call `search_reference_art({ query, source: "auto", view })`. Pass any returned `artUrl` into `run_comfy_workflow` via `images: { ref0: "<artUrl>" }`.
- For non-pixel concept studies or pose/composition edits, read [references/ideogram-4-prompting.md](references/ideogram-4-prompting.md) and pass a bare minified Ideogram 4.6 JSON caption directly to `run_comfy_workflow({ preset: "ideogram-4.6", prompt: "{...}" })` (or `"ideogram-4.6-edit"` with `images: { source: "..." }` and an `{"instruction_caption":{...}}` JSON prompt). Never downscale concept art into production pixels; pass its URL into `krea2-pixel-ref` (`ref+t2i`).

## 2. Sprite & Concept Generation (`run_comfy_workflow` + `inspect_comfy`)
- **Particle art**. Prefer guided Krea 2 for distinctive **4–8 px motifs** such as a faceted shard or curled petal. **Hand-place 1–3 px accents and draw the decay cels by hand** in the sandbox or Aseprite. Size means the longest painted side unless the designer specifies a pixel count. A 7 px thorn can fill 7×4 px with a hooked base and a one-pixel point. A 3×3 guide can still seed a 5×5 glint.
- For a generated key pose use [the sandbox recipe](references/vfx-runtime.md#tiny-fragments-and-krea-2) with `run_comfy_workflow`, `krea2-pixel-ref`, a **128×128 canvas** and one 1× PNG guide in `images.ref0`. Set `particleSize` to the painted limit. The entire guide PNG must fit that limit. For a 6×6 chip try a 4×5 guide. The service adds the margin and returns a private 8×8 clip for each fit.
- **Card sprite preset**: Call `run_comfy_workflow` with `preset` (`"krea2-pixel"` for `t2i`, `"krea2-pixel-ref"` for `ref+t2i` with `images: { ref0: ... }`), your full `prompt` written directly per [references/caption-guide.md](references/caption-guide.md), optional `lora` (defaults to `krea2-sprites-s8-vl-mix-latest.safetensors`), `batchSize` (`1..8`), and **`width`/`height` matched to the creature's in-game size bucket** (`192` tiny/token/item, `352` small 1–3 mana minion, `544` standard minion/hero default, `1024` giant/boss) so sprites stay at consistent pixel pitch! Also pass `backgroundSource` (`"border"` or `"none"`), `backgroundHex` (`"#ff00ff"` or `"#aaff00"`), `projection` (`"orthogonal"` or `"iso_2to1"`), and optional `cardKey`.
- **Discovering checkpoints or custom graphs**: Call `inspect_comfy()` to list installed LoRAs/models and presets; pass `workflow: "<name>"` to inspect a starter graph or `query`/`nodes` to build a custom graph.
- **Assigning art**. Outside particle mode, `run_comfy_workflow` allocates variation badges (`A1..An`) for `pixel_art` outputs and private URLs for `concept_art`. Assign chosen badges to cards via `upsert_cards` (`cards: [{ cardKey, assignBadgeOrArtHash: "A2" }]`).

## 3. Combining ComfyUI + Besprited (`edit_aseprite_asset`)
Read [references/besprited-drawing.md](references/besprited-drawing.md) before calling `edit_aseprite_asset`.
- **For character and concept art, generate first, refine second**: Generate candidates with `run_comfy_workflow`, inspect them, then open the strongest candidate in Besprited (`besprited_open`, `connectWidget: true`) for surgical `1×1` fixes (anatomy, eyes, outline gaps, stray matte pixels, palette cleanup) or animation frames. For major pose/angle changes, run a new `krea2-pixel-ref` pass instead of redrawing everything by hand.
- **Inspect unchunked `8×` + `1×`**: Never chunk `8×` slices at Spellsource sizes (`≤ 128×128`). Pass the returned `revision` as `expectedRevision`.
- **Drawing from scratch**: Exterior + interior `1×1` linework first → audit (`besprited_audit_outlines`, `besprited_probe_pixels`) → region-bounded flat fills (`besprited_inspect_fills`) → top-left shading → sel-out interior seams → save (`besprited_save`).

## 4. Spell & Status VFX (`build_spell_vfx`)
Read [the runtime guide](references/vfx-runtime.md) before authoring VFX. For scripted animation also open [the Luau playbook](references/luau-playbook.md).
- **Choose a gesture first.** For a complete projectile or a brief asking for ideas, read [the four layered casts](references/layered-casts.md). Use `run_workspace_python` with `vfxStudy` to start from rising crosses (`jade-benediction`), a hollow blade (`sunstone-cleave`), a splitting lance (`glacier-chisel`) or a flower opening around the target (`briarheart`). Change the gesture to fit the brief.
- Give each sprite a job. Try a distinct head, a material trail and sparse lights moving at a different speed or in a different direction. Repeat one shape from hand to impact. Open space over the face within two ticks. Remove accents that compete with the head.
- For a new 4–8 px motif, [guide Krea on 128×128](references/vfx-runtime.md#tiny-fragments-and-krea-2). Pick one key pose from the batch. Keep its `workspacePath` for editing or pass a reviewed `pngUrl` as a one-frame clip. Plot 1–3 px sparks directly. Hand-draw the breakup on a fixed pivot, e.g. a 6×6 shard → 3×3 chip → one bright pixel, each in an 8×8 cell.
- **Make a spell as one request.** For a finished project spell, use the card key you created or found. Infer the gesture and colors, author and verify the effect, and present the reviewed cast through `build_spell_vfx`. Chat shows the Unity animation and filmstrip automatically. Keep the working files private. The existing approval step applies the playable hierarchy to the card. A WebP, a preview or a proposal alone does not change the card. Respect requests limited to rules, standalone studies or previews.
- **Show the finished pixels.** `inspectPng` is your private visual check. For standalone sandbox drawings and redraws, save and inspect a compact nearest-neighbor preview, then embed it in the reply with `![Finished cels](/workspace/artifacts/chips-preview.png)` using the real path. Include the native PNG in the same reply. Chat groups these files in one player. One row of 8×8 cels named `*-strip.png` already plays at 12 FPS. Skip duplicate links, per-file headings and baked-in labels. Identify which pose you chose or redrew. Leave generated images already visible in the chat unduplicated.
- For a simpler base plan or a status in `run_workspace_python`, follow the [editable study recipe](references/luau-playbook.md#start-in-the-coding-sandbox) to run `spellsource-vfx init` once, edit the local Python, Luau and Aseprite files, then rerun `study.py`. Use `inspectPng` for the actual cels and Unity filmstrip. Choose `classic-arc` for a single arc, `ember-recall` for a return or `rim-light` for a `BUFF_AURA`.
- Pass the printed `hierarchyPath` and `hierarchySha256` to `build_spell_vfx`. Keep edited sheets in the artifact. For a quick API probe use `build_spell_vfx({cardKey, effectCategory: "PROJECTILE", luauPreset: "ember-recall", validateOnly: true})`.
- Read missed lines for every program. Use `probeTargetCardId` to exercise a conditional actor branch. Remove `validateOnly` before rendering. Verify actual Unity playback, actor overlap, hit timing and the tail. Compare in WebGL and check the recorded battlefield cast.
- Check a static `statusVisualJson.luauCompanion` with `build_spell_vfx({cardKey, validateOnly: true, statusCompanion: {source}})`. The [status example](references/luau-playbook.md#draw-a-status-on-the-actor-mask) explains the masks, fallback, and save path.
- Inspect the approved battlefield reference via `inspect_project_and_catalogue({ includeApprovedStatusReference: true, includeAnalytics: false })`.
- Pick one legible gesture. Study [the editable fragment sheet](assets/combat_fragments.aseprite) for examples of a silhouette breaking up at 12 FPS. Tween paths at 60 FPS, snapping the final position to the pixel grid. Let Shuriken carry the wake, falling chips or rising smoke.
- Use `build_spell_vfx({cardKey, effectCategory, previewOnly: true, ...})`. In the code sandbox run `spellsource-vfx lint effect.json`. **Wrong pitch** needs a mathematical correction. **Too many or too few painted pixels** needs a redraw. **Too much travel** needs motion changes. Keep these decisions separate.
- Render the exact hierarchy against small and large hosts. Scrub the filmstrip, watch the animated preview at game scale and compare to the approved reference. Iterate on cels or motion. Attach the reviewed hierarchy with `previewOnly: false`.

## 5. Card Art Slots & Layout Overrides (`cardDesc.art`)
- `art.sprite` (default), `art.cardSprite` (`artSlot: "cardSprite"`), `art.battlefieldSprite` (`artSlot: "battlefieldSprite"`).
- Flip overrides: `{ named, pivot, flipX, flipY, overrideFlip: true }` (or `flipOverride` in `upsert_cards`).
- `art.cardLayoutJson`: `cardSize: { width, height }` (`32..512`, default `124×190`), `fullArt: true`, `showSpellEffectOnCard`, `hide: [...]`, and per-slot `elements` overrides.
- `art.skinOverridesJson` (on `MISC_CONTENT`, `FORMAT`, or game-rules setup cards): replaces backgrounds, base tiles, icons, frames, or any Unity sprite/element match-wide without touching prefabs (`{ "slots": { "board.background"|"board.tile"|"board.podium"|"mana.available"|"mana.used"|"mana.locked"|"card.frame"|"card.banner"|"icon.attack"|"icon.health"|"icon.armor"|"icon.end_turn"|"icon.deck"|"icon.gold"|"status.<name>": "/art/<sha256>.png" | { sprite, color, imageType, pixelsPerUnitMultiplier, active } }, "sprites": { "<builtInSpriteName>": ... }, "paths": { "Background/Layer 1": ... } }`). Live-updates in active WebGL matches and restores losslessly on match exit.
