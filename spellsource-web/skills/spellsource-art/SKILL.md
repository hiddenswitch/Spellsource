---
name: spellsource-art
description: Draw, repair or assign card art and status effects. Build a custom playable arena with Blender and responsive Luau layout. Choreograph a spell or minion event, demonstrate a turn in Unity or make a requested concept study.
---

# Spellsource art and animation

## Choose what the player should see

For a layout or clearance question, inspect [Unity captures in Blender](references/battlefield-layout.md#inspect-unity-geometry-in-blender). Start from the packed scene or the Besprited safe regions. Reusable scripts, cels and workflows live under `/opt/spellsource-examples/spellsource-art/` in the worker. Copy the required file and print only relevant fields.

For a new or revised venue, [measure, generate and repair it](references/battlefield-layout.md#finish-the-painting) before offering Play. Measure visible actors and props on the shared grid. Preserve the original paint when moving a prop. Test sparse and full ranks across the [responsive layouts](references/battlefield-layout.md#check-the-playable-layout), fix collisions, then stage the exact finished PNG with `battlefield.artPath`.

For minions, [choose the action](references/actor-events.md) from the rules. Bind the same SpellVfx hierarchy to `actorEvents.cast` for triggered damage or `attack` for a physical strike. Use `trigger` for an accent on the source.

Read the card, its rules and existing assets. For a battlefield, hand or matchup, use the saved project cards and stage them with `live-playtest-and-rebalance`. Only design a new background or standalone image when that is the requested object.

| Request | Start here |
| --- | --- |
| Demonstrate an existing action | [Direct a turn in Unity](references/preview-inputs.md). Keep the saved cards intact. |
| Create or illustrate a spell | Pair its [sprite](references/caption-guide.md) with a [choreographed cast](references/battlefield-casts.md) and an inline preview for each spell. This includes batches and sprite choices. Respect illustration-only and effect-only requests. |
| Show a persistent condition | [Draw on the actor mask](references/luau-playbook.md#draw-a-status-on-the-actor-mask) or [attach an aura](references/vfx-runtime.md#status-contours-and-attachment). Check removal. |
| Give a minion a new move or reaction | [Bind the relevant actor event](references/actor-events.md). Keep the other events intact. |
| Repair a sprite or refine its animation | [Open the existing art in Besprited](references/besprited-drawing.md). |
| Design a playable arena or move game pieces around scenery | [Blender blockout, Krea 2 painting and responsive layout](references/battlefield-layout.md). Stage a match on it. |
| Edit a fixed skin or prop | [Backgrounds and tiles](references/backgrounds.md) and [2:1 dimetric pixels](references/besprited-dimetric.md). |
| Make a concept or edit a reference image | [ComfyUI presets](references/comfyui-recipes.md) and [Ideogram captions](references/ideogram-4-prompting.md). |

## The first spell preview

When asked for a spell effect, make the first preview a **finished, distinctive cast on the Unity battlefield**. A short prompt leaves the art direction to you. Read the card, its art and the designer’s earlier refinements. Carry those choices forward. Draw the missing parts and refine them in the sandbox. Keep rough passes, generic presets and isolated tests private unless requested.

With the text hidden, what should the viewer understand? Separate the targeting gesture from the spell’s physical action. Decide where the force starts, what changes, who reacts, who benefits and what remains. Some spells need no projectile. Use the [reasoning behind these casts](references/battlefield-casts.md#why-these-casts-work) for every spell, including original mechanics.

- **Web Wrap** returns units. The receiving hand outlines itself, sends out silk, winds two units into white cocoons and reels them into waiting card slots. The pull explains where they went.
- **Coin Toss** hurts once and rewards twice. A fiery spinning coin leaves the drop point. Two smaller coins drift from the hit to the two heroes. Losing heat and speed distinguishes a gift from another attack.
- **Meteor / Asteroid Impact** has weight. A growing shadow marks the victim before the rock accelerates from above. The body dips and chips kick out at its feet. Any excess damage originates at the crater.

**Make it belong.** Compare the card, its class peers and neighboring effects. Carry a recognizable shape, material or accent color through the action. Match the board’s pixel pitch, outlines, lighting and motion. Let the decisive beat take the strongest contrast briefly. Keep faces, weapons, status rims, numbers and hands readable. A single well-timed glint can carry a quiet spell. Add a layer only when it says something new.

Review at game size. Could a recolor pass for an unrelated spell? Is a recipient easy to miss? Does an actor hide the ending? Fix those issues before presenting. Show the complete action first and keep the explanation short. Give every spell in a batch the same care.

## Stage the turn in Unity

Use one `build_spell_vfx` call per turn with `previewOnly: true` and `battlefieldStudy`. [Set up the position](references/battlefield-casts.md#design-a-different-position) to expose the action. Supply real cards for draws, summons and Aftermath.

- For ordinary combat set `action: "attack"`, the attacker’s `cardKey`, `attackerIndex` and one legal defender. Omit the hierarchy. The engine resolves combat.
- For spells and hero powers include the checked `hierarchyPath` and `hierarchySha256`. The scene illustrates the specified outcomes. Verify rules in a playtest.
- [Direct the input](references/preview-inputs.md) separately from the motion. Set `requiresTarget` from the player’s choice. [Check both views](references/battlefield-casts.md#stage-the-two-views-of-a-transfer) for occlusion, hand transfers and readable counters. Clear Auto-play to test manual input and reset.

## Compose and review an effect

1. **Choose the action first.** An existing script is optional. Build a [hierarchy](references/particle-hierarchy-spec.json) from scratch, start a new plan with `spellsource-vfx init` or adapt the card’s current effect. For optional studies, use `run_workspace_python` with a `vfxStudy` for editable [battlefield scenes](references/battlefield-casts.md#runnable-starting-points), [catalogue casts](references/catalogue-casts.md) or [layered projectiles](references/layered-casts.md).
2. **Build the motion.** Use the [runtime guide](references/vfx-runtime.md) and [Luau playbook](references/luau-playbook.md). Draw distinctive poses at 12 FPS. Tween at 60 FPS and snap to the 50 PPU grid. Let Shuriken handle physical drift, tapered wakes and falling chips. Use one contact per hit. Tie actor reactions to contact.
3. **Check the drawings.** Run `spellsource-vfx lint effect.json`. Fix wrong pixel pitch mathematically, redraw oversized or undersized ink, and tune velocity or lifetime for excess travel. Fit impact poses to both actor dimensions. Inspect `splash.json` where available. Compare Floating Eye and Tank Demon on the same saved plan. Open space over the face within two ticks.
4. **Probe the code.** Use `validateOnly: true` on the actual spell hierarchy. Read missed lines for every program and use `probeTargetCardId` for conditional branches. Check a [static status companion](references/luau-playbook.md#draw-a-status-on-the-actor-mask) separately with `build_spell_vfx({cardKey, validateOnly: true, statusCompanion: {source}})`.
5. **Watch the actual effect.** Remove `validateOnly` before rendering. Inspect the cels and Unity filmstrip with `inspectPng`, watch motion at game scale and check WebGL for occlusion, contact timing and the clear tail. Compare statuses to `inspect_project_and_catalogue({includeApprovedStatusReference: true, includeAnalytics: false})`. Check an aura on the equipped actor through removal. A `BUFF_AURA` uses a host preview without `battlefieldStudy`.

## Present or attach

For unpublished project cards, assign finished sprites and attach reviewed VFX by default. Applying art associates it with the playable card. Create the draft first. This applies to particle effects, actor animations, status drawings, layouts, and skins too. Preserve unrelated art and rules.

- **Scope.** Respect preview-only, rules-only and no-assignment requests. When the designer wants to choose, leave the alternatives unassigned. If only the illustration is undecided, still preview the cast and attach it to the draft unless asked to hold it. Check `matchingProjectCards[].publication` for existing cards. Published cards require an explicit assignment request or approval of that exact change. Treat `unknown` as published. Handle these separately from drafts. Publishing and standalone saves require an explicit request.
- **Attach an effect.** Reuse the exact reviewed `hierarchyPath` and `hierarchySha256` with `previewOnly: false`. Omit `battlefieldStudy` and `validateOnly`. For a static status drawing, pass the final `statusCompanion` by itself with the card key. Verify the returned revision. A preview or pending proposal leaves the card unchanged.
- **Standalone studies.** [Present the selected drawing or animation](references/vfx-runtime.md#present-a-cast) with actual artifact paths. `inspectPng` is private. Avoid repeating images already visible in chat.

## Draw and assign sprites

- **New sprite.** Pass the intended `cardKey` and optional `artSlot` for a project sprite. A single result applies to a draft immediately. Use `previewOnly: true` for studies. Multiple variations wait for a selection. Choose the [subject size and caption](references/caption-guide.md). Call `run_comfy_workflow` with `krea2-pixel` for text or `krea2-pixel-ref` with `images.ref0` to guide a new sprite. A reference from `search_reference_art` supplies an `artUrl`. Keep concept art out of playable slots.
- **Tiny fragments.** For distinctive **4–8 px** poses, [guide Krea 2 on a 128×128 canvas](references/vfx-runtime.md#tiny-fragments-and-krea-2) with `particleSize` set to the longest painted side. Hand-place **1–3 px** accents and draw decay cels on a fixed pivot.
- **Refinement.** Read the [drawing guide](references/besprited-drawing.md) before calling `edit_aseprite_asset`. Open the strongest generated character with `besprited_open` and `connectWidget: true`. Inspect the complete sprite at 8× and 1×. Pass `revision` as `expectedRevision`. Repair anatomy, eyes, palette or matte pixels with 1×1 edits. Save the final edit with `besprited_save` on the intended card and slot.
- **Assignment.** Check `applied` and `notApplied` first. For a selected alternative or an existing artifact, use the actual variation badge, saved Besprited art hash or workspace PNG path. For example, call `upsert_cards({summary: "Assign the lookout sprite", cards: [{cardKey: "minion_alley_lookout", assignBadgeOrArtHash: "A2"}]})`. Include the full `cardDesc` when creating a card in the same call. For an art-only edit, omit `cardDesc` to preserve the rules. Check the returned card frame. Keep raw concepts and particle cells out of sprite slots.

## Card art slots and layout overrides (`cardDesc.art`)
- For [custom tray icons, computed layouts and spells that touch a stat](references/luau-playbook.md#animate-a-card-or-stat), test the source with `spellsource-vfx validate --card-layout`. Review the hand card and check the actual holders in a Unity turn.
- `art.sprite` (default), `art.cardSprite` (`artSlot: "cardSprite"`), `art.battlefieldSprite` (`artSlot: "battlefieldSprite"`), `baseCardSprite` inside `art.cardLayoutJson` (`artSlot: "battlefieldCardSprite"`, custom `42×25` @ `50 PPU` dimetric card beneath a battlefield minion), and `art.statusIcon` (`artSlot: "statusIcon"`, custom `50 PPU` status tray icon on enchanted minions).
- Flip overrides: `{ named, pivot, flipX, flipY, overrideFlip: true }` (or `flipOverride` in `upsert_cards`).
- `art.cardLayoutJson`:
  - `preset` (`"default" | "full_art" | "middle_tray" | "top_tray" | "stat_banner"`), `cardSize: { width, height }` (`32..512`, default `124×190`), `fullArt: true`, `showSpellEffectOnCard`, `baseCardSprite` / `baseCard`, `hide: [...]`, `hideTrayIcons: [...]`.
  - `elements` (`iconTray`, `attack`, `attackIcon`, `attackText`, `health`, `healthIcon`, `healthText`, `mana`, `manaIcon`, `manaText`, `baseCard`, `title`, `description`, `sprite`): computable `dock` (`"footer" | "above_description" | "middle_band" | "below_title" | "left_rail" | "right_rail"` on 2D cards; `"footer" | "below_stats" | "above_stats" | "top_of_card" | "left_of_card" | "right_of_card" | "crown"` on 3D actors), `50 PPU` integer `offsetPx`, `sizePx`, `sprite`, `color`, `drawMode`.
  - `trayIcons` (`[{ id, sprite, order, tint, fps, count, surface, replaceBuiltIn }]`), `badgeEffects` (`attack` / `health` / `mana` / `iconTray` / `baseCard` with `when: "always" | "buffed" | "debuffed" | "damaged"`, `clip`, `fps`, `pulseColor`, `pulseHz`, `offsetPx`), inline `proceduralSprites`, and sandboxed Luau `luauScript` (`return function(ctx) ... end` returning dynamic layout/icon/badge overrides per surface and live stats, validated and compiled by `upsert_cards`).
  - Luau VFX plans (`apiVersion: 3`) expose `actor.attack_badge`, `actor.health_badge`, `actor.icon_tray`, `actor.base_card`, and `actor.mana_badge` sockets (`"target_attack"`, `"target_health"`, `"target_icon_tray"`, `"target_base_card"` in v2 `fx.*`).
- For match-wide `art.skinOverridesJson` (including `board.minion_card`) see [backgrounds and skin slots](references/backgrounds.md#match-wide-art-overrides).
