---
name: new-hero-class
description: >-
  Author a complete, playable custom Spellsource Hero Class end-to-end: CLASS card, 30-HP HERO card,
  2-mana HERO_POWER card, 10+ card Core set skeleton with explicit tokens and MISC_CONTENT mechanic tooltips,
  CCG design audit, sandbox compilation/fuzz tests, cohesive pixel art, 30-card starter deck, and live WebGL playtest.
  Activate whenever the user asks to create, design, build, or prototype a new class, hero, or faction.
---

# New Hero Class End-to-End Authoring

Match the scope to the request. For a sample matchup, reuse or create the class foundations and just the cards needed for the scene. Give them art and effects, validate them, then stage the position in Unity with `live-playtest-and-rebalance`. If the intended content is unclear, ask one focused question.

For a full class, follow all seven stages below.

## Required Reference Files
Read these bundled references via `skill_read` (or `resources/read` over MCP) before drafting cards:
- `references/class-triad-template.json` — Canonical `CardDesc` JSON templates for `CLASS`, `HERO`, `HERO_POWER`, and token cards.
- `references/class-color-ramps.json` — Optional palettes for the art highlight and shadow ramps.
- `references/nwo-and-team5-budgets.md` — Vanilla stat curve (`2 * mana + 1`), New World Order (NWO) Common complexity cap (`<= 24` words), and ASFAN targets (`0.9..1.5`).

## Ordered Tool-Call Sequence

### Stage 1 — Inspect the project and choose a class key
1. Call `inspect_project_and_catalogue` in `project_overview` mode. Reuse the committed `heroClass` UUID when editing an existing class.
2. For a new class, choose a unique card key such as `class_chronomancer`. Use that same key as the temporary `heroClass` for every card in the initial upsert. Choose a palette independently in `art`.

### Stage 2: Upsert the Core Class Triad (`HERO_POWER` -> `HERO` -> `CLASS`)
Call `upsert_cards` with all three foundational cards in one atomic revision (using keys `hero_power_<slug>`, `hero_<slug>`, `class_<slug>`):
1. **`HERO_POWER` (`hero_power_<slug>`)**:
   - `"type": "HERO_POWER"`, `"baseManaCost": 2`, `"collectible": false`, `"rarity": "FREE"`, `"heroClass": "<class_card_key>"`, `"fileFormatVersion": 1`.
   - Must define `"targetSelection"` (`"NONE"`, `"ANY"`, `"MINIONS"`, etc.) and `"spell"`.
2. **`HERO` (`hero_<slug>`)**:
   - `"type": "HERO"`, `"heroPower": "hero_power_<slug>"`, `"collectible": false`, `"rarity": "FREE"`, `"heroClass": "<class_card_key>"`, `"attributes": { "MAX_HP": 30, "HP": 30 }`, `"fileFormatVersion": 1`.
3. **`CLASS` (`class_<slug>`)**:
   - `"type": "CLASS"`, `"hero": "hero_<slug>"`, `"collectible": true`, `"rarity": "FREE"`, `"heroClass": "<class_card_key>"`, `"art"` color ramp from `references/class-color-ramps.json`, `"fileFormatVersion": 1`.

Read the assigned `heroClass` UUID from the committed CLASS in `cardsMap`. Reuse it exactly for every later class card, token, filter, encounter and deck. Keep neutral cards on `ANY`.

### Stage 3: Upsert the 10+ Card Core Skeleton + Explicit Tokens
Call `upsert_cards` to author at least **10 collectible class cards** spanning a smooth mana curve (`1` through `6+` mana) across rarities (`COMMON`, `RARE`, `EPIC`, `LEGENDARY`) and card types (`MINION`, `SPELL`, and `WEAPON` if weapon-using):
- **Explicit Token Rule**: Every `"card": "token_..."` referenced in `SummonSpell`, `ReceiveCardSpell`, or `TransformMinionSpell` MUST be authored in `cardsMap` with `"collectible": false` unless verified in the built-in catalogue.
- **Keyword Sync Rule**:
  - `"Opener:"` requires wrapped `"battlecry": { "targetSelection": "...", "spell": { ... } }` AND `"attributes": { "BATTLECRY": true }`.
  - `"Aftermath:"` requires unwrapped `"deathrattle": { "class": "...", ... }` AND `"attributes": { "DEATHRATTLES": true }`.
  - `"Discover"` (`DiscoverSpell`) MUST set `"excludeSource": true` and target a pool with `>= 3` collectible cards.
- **NWO Common Cap**: `COMMON` and `FREE` cards must stay `<= 24` words of rules text with single-concept clarity.
- **Mechanic Tooltips & Enchantment Text**: Follow `custom-mechanic-and-card` (author `MISC_CONTENT` or `CLASS` `tooltips` for custom keywords and explicit `"name"`/`"description"` on player-visible enchantments).

### Stage 4: Run CCG Design Audit & Fix Findings
1. Call `inspect_project_and_catalogue` with `mode: "design_audit"` and `primaryKeywords` listing the class's signature mechanic(s).
2. Check:
   - Missing triad links (`CLASS -> HERO -> HERO_POWER`) = `0`.
   - NWO Common complexity violations = `0`.
   - Unresolved token references or `< 3`-candidate Discover pools = `0`.
   - Primary mechanic ASFAN `>= 0.9` and Enabler:Payoff ratio `>= 1.5:1`.
3. Apply surgical fixes with `patch_project_state` (`mode: "json_patch"` or `"batch_transform"`) until the audit is clean.

### Stage 5: Compile, JIT & Fuzz-Test in the Sandbox
1. Call `execute_sandbox_check` (`fuzzGames: 5`, plus a Groovy/Java `TestBase.runGym` test for the class's signature mechanic or legendary).
2. Gate: `status` MUST be `"PASSED"` (`validSchema: true` and `jitCompiled: true` on every card). Fix any `CardValidation` or `DescBytecodeCompiler` diagnostics before proceeding.

### Stage 6: Generate Cohesive Pixel Art & Spell VFX
Follow the `spellsource-art` skill:
- For spells and hero powers, call `build_spell_vfx` with the card key, effect category, and colors.
- For heroes, minions, tokens, and equipment, call `run_comfy_workflow` (`preset: "krea2-pixel"` for first hero/minion anchors, `"krea2-pixel-ref"` for cohesive follow-ups).
- After the designer picks an image, bind it via `upsert_cards` (`artSelections`).

### Stage 7: Publish Cards, Build 30-Card Starter Deck & Launch Live Match
1. Call `manage_collection_decks_and_invites` (`operation: "publish_project_cards"`) so the custom class and cards are registered for deckbuilding.
2. Call `manage_collection_decks_and_invites` (`operation: "create_or_update_deck"`) with `heroClass: "<committed UUID>"` and 30 playable cards (2x of commons/rares + 1x legendary + neutral curve fillers if needed).
3. Call `manage_game_session` (`operation: "start_match"`, `mode: "BOT"`) with a seed and both players fully specified as described in `live-playtest-and-rebalance`. Include the committed UUID, hero, power, health, mana, opening hands and remaining card IDs for the new starter deck and the selected opponent so the user can immediately playtest their new class in the live `<BattlefieldAuthoring />` WebGL canvas (or offer `create_match_invite_qr` for PvP).
