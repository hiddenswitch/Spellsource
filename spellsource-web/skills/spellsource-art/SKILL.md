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
| Design or generate art for a spell or status | Draw the card sprite (`run_comfy_workflow`) **and** [choreograph the cast](references/battlefield-casts.md) + [compose and preview the particle effect](references/vfx-runtime.md) (`build_spell_vfx`). |
| Give a minion a custom attack, hit, heal, death, summon, afterAttack or trigger | [Bind an actor event](references/actor-events.md). Start with `moon-cut` for a slash. |
| Draw a card sprite or refine an animation | [Krea 2 captions](references/caption-guide.md) and [Besprited drawing](references/besprited-drawing.md). |
| Create a board or floor tile | [Battlefield backgrounds](references/backgrounds.md) and [2:1 dimetric pixels](references/besprited-dimetric.md). |
| Make a concept or edit an image | [ComfyUI presets and custom graphs](references/comfyui-recipes.md) and [Ideogram captions](references/ideogram-4-prompting.md). |

Respect requests limited to rules, previews or standalone studies. A playable turn needs no substitute illustration, HTML board or separate movie.

## The first spell preview

When asked for a spell effect, make the first preview a **finished, distinctive cast on the Unity battlefield**. A short prompt leaves the art direction to you. Read the card, its art and the designer’s earlier refinements. Carry those choices forward. Draw the missing parts and refine them in the sandbox. Keep rough passes, generic presets and isolated tests private unless requested.

With the text hidden, what should the viewer understand? Separate the targeting gesture from the spell’s physical action. Decide where the force starts, what changes, who reacts, who benefits and what remains. Some spells need no projectile. Use the [reasoning behind these casts](references/battlefield-casts.md#why-these-casts-work) for every spell, including original mechanics.

- **Web Wrap** returns units. The receiving hand outlines itself, sends out silk, winds two units into white cocoons and reels them into waiting card slots. The pull explains where they went.
- **Coin Toss** hurts once and rewards twice. A fiery spinning coin leaves the drop point. Two smaller coins drift from the hit to the two heroes. Losing heat and speed distinguishes a gift from another attack.
- **Meteor / Asteroid Impact** has weight. A growing shadow marks the victim before the rock accelerates from above. The body dips and chips kick out at its feet. Any excess damage originates at the crater.

**Make it belong.** Compare the card, its class peers and neighboring effects. Carry a recognizable shape, material or accent color through the action. Match the board’s pixel pitch, outlines, lighting and motion. Let the decisive beat take the strongest contrast briefly. Keep faces, weapons, status rims, numbers and hands readable. A single well-timed glint can carry a quiet spell. Add a layer only when it says something new.

Review at game size. Could a recolor pass for an unrelated spell? Is a recipient easy to miss? Does an actor hide the ending? Fix those issues before presenting. Show the complete action first and keep the explanation short. Give every spell in a batch the same care.

## Stage the turn in Unity

Use one `build_spell_vfx` call with `previewOnly: true` and `battlefieldStudy` per turn. Project and catalogue cards can both appear in a study. The designer can switch **POV**, leave **Auto-play** on or clear it to reset and take the action manually. A preview leaves the match and cards unchanged.

- **Ordinary physical attack.** Go directly to `battlefieldStudy.action: "attack"` with the attacking minion as `cardKey`, its `attackerIndex` and one legal defender. Omit the hierarchy. Supply real cards for draws, Aftermath and summons. The engine resolves the attack for both seats. Check the red crossed swords over the defender’s chest, contact particles, damage, survivors, deaths and reset.
- **Spell or hero power.** [Set the board](references/battlefield-casts.md#design-a-different-position) to make the effect visible. Give the right champion enough Lun and choose relevant hand cards, wounds, survivors and eligible targets. Include the checked `hierarchyPath` and `hierarchySha256`. These scenes illustrate the specified outcomes. Verify gameplay rules in a playtest.
- **Input and visibility.** Set `requiresTarget` from the player's choice independently of recipient count. Use `battlefieldStudy.inputLuau` to direct the gesture or give the opposite seat more time. For inspectable piles, set each owner's `deckCardIds`, the still-public subset `knownDeckCardIds` and any `graveyardCardIds`. Include named copies in the totals.
- **Depth and transfers.** [Inspect both views](references/battlefield-casts.md#stage-the-two-views-of-a-transfer). Trace the receiving hand border, pull replacement sprites to their slots and check the arriving cards. Use the foreground Lun rim for resource grants. Test overhead effects on a crowded row through contact.

## Compose and review an effect

1. **Choose the action first.** An existing script is optional. Build a [hierarchy](references/particle-hierarchy-spec.json) from scratch, start a new plan with `spellsource-vfx init` or adapt the card’s current effect. For optional studies, use `run_workspace_python` with a `vfxStudy` for editable [battlefield scenes](references/battlefield-casts.md#runnable-starting-points), [catalogue casts](references/catalogue-casts.md) or [layered projectiles](references/layered-casts.md).
2. **Build the motion.** Use the [runtime guide](references/vfx-runtime.md) and [Luau playbook](references/luau-playbook.md). Draw distinctive poses at 12 FPS. Tween at 60 FPS and snap to the 50 PPU grid. Let Shuriken handle physical drift, tapered wakes and falling chips. Use one contact per hit. Tie actor reactions to contact.
3. **Check the drawings.** Run `spellsource-vfx lint effect.json`. Fix wrong pixel pitch mathematically, redraw oversized or undersized ink, and tune velocity or lifetime for excess travel. Fit impact poses to both actor dimensions. Inspect `splash.json` where available. Compare Floating Eye and Tank Demon on the same saved plan. Open space over the face within two ticks.
4. **Probe the code.** Use `validateOnly: true` on the actual spell hierarchy. Read missed lines for every program and use `probeTargetCardId` for conditional branches. Check a [static status companion](references/luau-playbook.md#draw-a-status-on-the-actor-mask) separately with `build_spell_vfx({cardKey, validateOnly: true, statusCompanion: {source}})`.
5. **Watch the actual effect.** Remove `validateOnly` before rendering. Inspect the cels and Unity filmstrip with `inspectPng`, watch motion at game scale and check WebGL for occlusion, contact timing and the clear tail. Compare statuses to `inspect_project_and_catalogue({includeApprovedStatusReference: true, includeAnalytics: false})`. Check an aura on the equipped actor through removal. A `BUFF_AURA` uses a host preview without `battlefieldStudy`.

## Present or attach

For unpublished project cards, assign the finished art and attach reviewed VFX by default. Choose the strongest fitting result for each intended card, including new class or scene cards and requested replacements. Preserve existing art on unrelated edits.

- **Scope.** Respect preview-only, rules-only and no-assignment requests. Keep concepts and references private. When the designer wants to choose, show the alternatives without assigning one. Resolve an unclear image or destination first. For existing project cards check `matchingProjectCards[].publication` in `inspect_project_and_catalogue`. Published cards require an explicit assignment request or approval of the exact change. Treat `unknown` as published. Separate protected cards from draft batches. Publishing and standalone saves to a collection or workspace require their own explicit request.
- **Spell art completeness.** Whenever the designer asks for art on a spell (or on a batch of cards that includes spells), deliver **both** the card illustration (`run_comfy_workflow`) **and** its particle effect + inline preview (`build_spell_vfx`) unless they explicitly request 2D illustrations only. When showing multiple sprite options for the designer to pick from, leave the sprite options unassigned for selection while still creating and previewing each spell's particle effect (and attaching reviewed VFX to unpublished project spells unless asked not to save).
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
