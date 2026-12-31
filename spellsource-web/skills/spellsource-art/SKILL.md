---
name: spellsource-art
description: >-
  Unified guide for Spellsource card pixel art, ComfyUI sprite & concept workflows, Besprited pixel
  editing, scripted Luau spell and status VFX with 12 FPS cels and 60 FPS motion, and card art slots. Activate ONCE per thread whenever generating,
  editing, critiquing, or assigning card art, concept studies, spell VFX, minion event animations, or recorded battlefield action previews.
---

# Spellsource Art, ComfyUI, Besprited & Spell VFX

## Choose the requested result

For game content, work from the actual project and catalogue. Read the card and its nested rules, create any requested cards, and give them playable sprites and effects. Preserve supplied and catalogue names. For original names use a compact name or descriptive phrase such as *Alley Lookout*. Omit comma-separated epithets.

| Request | Start here |
| --- | --- |
| See a unit attack, cast a spell or use a hero power | [Direct a playable turn](references/preview-inputs.md) with `build_spell_vfx`. Use the real Unity player in chat. |
| Design a spell or status | [Choreograph the card](references/battlefield-casts.md), then [compose and measure the effect](references/vfx-runtime.md). |
| Give a minion a custom attack, hit, heal, death, summon, afterAttack or trigger | [Bind an actor event](references/actor-events.md). Start with `moon-cut` for a slash. |
| Draw a card sprite or refine an animation | [Krea 2 captions](references/caption-guide.md) and [Besprited drawing](references/besprited-drawing.md). |
| Create a board or floor tile | [Battlefield backgrounds](references/backgrounds.md) and [2:1 dimetric pixels](references/besprited-dimetric.md). |
| Make a concept or edit an image | [ComfyUI presets and custom graphs](references/comfyui-recipes.md) and [Ideogram captions](references/ideogram-4-prompting.md). |

Respect requests limited to rules, previews or standalone studies. A playable turn needs no substitute illustration, HTML board or separate movie.

## Stage the turn in Unity

Use one `build_spell_vfx` call with `previewOnly: true` and `battlefieldStudy` per turn. Project and catalogue cards can both appear in a study. The designer can switch **POV**, leave **Auto-play** on or clear it to reset and take the action manually. A preview leaves the match and cards unchanged.

- **Ordinary physical attack.** Go directly to `battlefieldStudy.action: "attack"` with the attacking minion as `cardKey`, its `attackerIndex` and one legal defender. Omit the hierarchy. Supply real cards for draws, Aftermath and summons. The engine resolves the attack for both seats. Check the red crossed swords over the defender’s chest, contact particles, damage, survivors, deaths and reset.
- **Spell or hero power.** Use the [battlefield playbook](references/battlefield-casts.md) even for a name-only request. Infer the moving material, origin, contacts, secondary rewards and final state from the rules. Choose a plausible class, Lun, hands, wounded units and eligible recipients. Include the checked `hierarchyPath` and `hierarchySha256`. These scenes illustrate the specified outcomes. Verify gameplay rules in a playtest.
- **Input and visibility.** Set `requiresTarget` from the player's choice independently of recipient count. Use `battlefieldStudy.inputLuau` to direct the gesture or give the opposite seat more time. For inspectable piles, set each owner's `deckCardIds`, the still-public subset `knownDeckCardIds` and any `graveyardCardIds`. Include named copies in the totals.
- **Depth and transfers.** [Inspect both views](references/battlefield-casts.md#stage-the-two-views-of-a-transfer). Trace the receiving hand border, pull replacement sprites to their slots and check the arriving cards. Use the foreground Lun rim for resource grants. Test overhead effects on a crowded row through contact.

## Compose and review an effect

1. **Choose a gesture.** In `run_workspace_python`, set `vfxStudy` to an editable starting point. Try [battlefield scenes](references/battlefield-casts.md) for a fall from above (`asteroid-impact`), a hand return (`web-wrap`) or a resource grant (`lunstone`). Use [catalogue casts](references/catalogue-casts.md) for volleys (`chaos-bolts`, `8th-heaven-formation`) and reactions (`winds-grace`). For a projectile, the [four layered casts](references/layered-casts.md) offer rising crosses, a hollow blade, a splitting lance and a bloom.
2. **Build the motion.** Read the [runtime guide](references/vfx-runtime.md) for clip roles and the [Luau playbook](references/luau-playbook.md) for scripted motion. For a base plan, run `spellsource-vfx init` once with `classic-arc`, `ember-recall` or `rim-light` (`BUFF_AURA`), edit the sources and rerun `study.py`. A [two-layer hierarchy](references/particle-hierarchy-spec.json) also works. Paint poses at 12 FPS, tween paths at 60 FPS and snap the final position to the 50 PPU grid. Let Shuriken carry the wake and falling chips. Give each sprite a distinct job. Keep one contact per target occurrence.
3. **Check the drawings.** Run `spellsource-vfx lint effect.json`. Fix wrong pixel pitch mathematically, redraw oversized or undersized ink, and tune velocity or lifetime for excess travel. Fit impact poses to both actor dimensions. Inspect `splash.json` where available. Compare Floating Eye and Tank Demon on the same saved plan. Open space over the face within two ticks.
4. **Probe the code.** Try `build_spell_vfx({cardKey, effectCategory: "PROJECTILE", luauPreset: "ember-recall", validateOnly: true})`. Read missed lines for every program and use `probeTargetCardId` for conditional branches. Check a [static status companion](references/luau-playbook.md#draw-a-status-on-the-actor-mask) separately with `build_spell_vfx({cardKey, validateOnly: true, statusCompanion: {source}})`.
5. **Watch the actual effect.** Remove `validateOnly` before rendering. Inspect the cels and Unity filmstrip with `inspectPng`, watch motion at game scale and check WebGL for occlusion, contact timing and the clear tail. Compare statuses to `inspect_project_and_catalogue({includeApprovedStatusReference: true, includeAnalytics: false})`. Check an aura on the equipped actor through removal. A `BUFF_AURA` uses a host preview without `battlefieldStudy`.

## Present or attach

For unpublished project cards, assign the finished art and attach reviewed VFX by default. Choose the strongest fitting result for each intended card, including new class or scene cards and requested replacements. Preserve existing art on unrelated edits.

- **Scope.** Respect preview-only, rules-only and no-assignment requests. Keep concepts and references private. When the designer wants to choose, show the alternatives without assigning one. Resolve an unclear image or destination first. For existing project cards check `matchingProjectCards[].publication` in `inspect_project_and_catalogue`. Published cards require an explicit assignment request or approval of the exact change. Treat `unknown` as published. Separate protected cards from draft batches. Publishing and standalone saves to a collection or workspace require their own explicit request.
- **Finished project effect.** Chat displays the Unity preview from `build_spell_vfx`. Attach the reviewed hierarchy using its `hierarchyPath` and `hierarchySha256` with `previewOnly: false`. Omit `battlefieldStudy` and `validateOnly`. Verify the returned revision. A pending proposal or preview leaves the card unchanged.
- **Standalone drawings and studies.** [Present the selected work](references/vfx-runtime.md#present-a-cast) in one reply. For sandbox redraws inspect a compact nearest-neighbor preview privately with `inspectPng`, then embed it with `![Finished cels](/workspace/artifacts/chips-preview.png)` using the actual path. Include the native PNG. Chat groups these files in one player. A row of 8×8 cels named `*-strip.png` plays at 12 FPS. Identify the chosen pose and avoid repeating images already visible in chat.

## Draw and assign sprites

- **Card art.** Write the [sprite caption](references/caption-guide.md) and call `run_comfy_workflow` with `preset: "krea2-pixel"` for text or `"krea2-pixel-ref"` with `images.ref0` for a reference. Match square `width` and `height` to the subject. Use 192 for tokens and items, 352 for small minions, 544 for standard units and heroes, or 1024 for giants. Set `batchSize` from 1 to 8. See [preset options](references/comfyui-recipes.md) for background, projection and LoRA choices. Call `inspect_comfy()` for installed models or pass `workflow` for a starter graph.
- **Tiny fragments.** For distinctive **4–8 px** motifs [guide Krea 2 on a 128×128 canvas](references/vfx-runtime.md#tiny-fragments-and-krea-2) with `krea2-pixel-ref`. Set `particleSize` to the longest painted side. The entire 1× PNG in `images.ref0` must fit that limit. Try a 4×5 guide for a 6×6 chip. Pick one private 8×8 cell, keep its `workspacePath` for editing or use its `pngUrl` for a one-frame clip. Hand-place **1–3 px** accents and draw decay cels on a fixed pivot as in the [fragment sheet](assets/combat_fragments.aseprite).
- **Reference and concept.** Use `search_reference_art({query, source: "auto", view})` for an `artUrl`. For a concept study, write a [bare minified JSON caption](references/ideogram-4-prompting.md) for `ideogram-4.6`. For `ideogram-4.6-edit`, supply `images.source` and an `instruction_caption` object. Use the concept URL to guide a fresh pixel sprite through `krea2-pixel-ref`. Keep the original concept out of production art slots.
- **Refinement.** Read the [drawing guide](references/besprited-drawing.md) before calling `edit_aseprite_asset`. Open the strongest generated character with `besprited_open` and `connectWidget: true`. Inspect the complete sprite at 8× and 1×. Pass `revision` as `expectedRevision`. Repair anatomy, eyes, palette or matte pixels with 1×1 edits. Regenerate for large pose changes. For scratch characters, audit exterior and interior linework before flat fills, upper-left lighting and selective outlines. Save with `besprited_save`.
- **Assignment.** Use the actual variation badge, saved Besprited art hash or workspace PNG path. For example, call `upsert_cards({summary: "Assign the lookout sprite", cards: [{cardKey: "minion_alley_lookout", assignBadgeOrArtHash: "A2"}]})`. Include the full `cardDesc` when creating a card in the same call. For an art-only edit, omit `cardDesc` to preserve the rules. Check the returned card frame. Keep raw concepts and particle cells out of sprite slots.

## Card art slots and layout overrides (`cardDesc.art`)
- `art.sprite` (default), `art.cardSprite` (`artSlot: "cardSprite"`), `art.battlefieldSprite` (`artSlot: "battlefieldSprite"`).
- Flip overrides: `{ named, pivot, flipX, flipY, overrideFlip: true }` (or `flipOverride` in `upsert_cards`).
- `art.cardLayoutJson`: `cardSize: { width, height }` (`32..512`, default `124×190`), `fullArt: true`, `showSpellEffectOnCard`, `hide: [...]`, and per-slot `elements` overrides.
- `art.skinOverridesJson` (on `MISC_CONTENT`, `FORMAT`, or game-rules setup cards): replaces backgrounds, base tiles, icons, frames, or any Unity sprite/element match-wide without touching prefabs (`{ "slots": { "board.background"|"board.tile"|"board.podium"|"mana.available"|"mana.used"|"mana.locked"|"card.frame"|"card.banner"|"icon.attack"|"icon.health"|"icon.armor"|"icon.end_turn"|"icon.deck"|"icon.gold"|"status.<name>": "/art/<sha256>.png" | { sprite, color, imageType, pixelsPerUnitMultiplier, active } }, "sprites": { "<builtInSpriteName>": ... }, "paths": { "Background/Layer 1": ... } }`). Live-updates in active WebGL matches and restores losslessly on match exit.
