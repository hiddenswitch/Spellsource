# Spellsource VFX Runtime, Animation Sheets & Critique

## Event & Entity Bindings

| Intent | Runtime Behavior |
| --- | --- |
| Caster flash only | Source-local `Cast` plays on `SpellCasted`. |
| Projectile + impact | `MissileFiredHandler` resolves source/targets, classifies `Cast`/`Missile`/`Hit` children, and plays `MissileView.AuthoredFlight` along a cubic Bézier curve. Orient the head by tangent; keep world-space wake particles behind the head. |
| Target burst / nova | Start from `IMPACT` or `AOE_NOVA`; test empty and crowded lanes. |
| Persistent enchantment | `BUFF_AURA` builds an `OngoingStatus` hierarchy bound to `EnchantmentVisualRegistry` and actor state. Track one instance per host, reconcile refreshes, and clear emission/particles on removal, death, or view recycling. |

Approved AGY battlefield reference (`assets/approved-status-board.png`, 734×412 CSS px @ DPR 2): Frozen uses a character-shaped ice shell fitted to the host's source pixels/pivot, leaving the pedestal clear and keeping gold Divine Shield and green playable outlines visible.

Six AGY reference sprites: Floating Eye (`15×15`), Bogling (`22×23`), Cat (`21×32`), Dryad (`28×40`), Dreadnaught (`43×59`), Tank Demon (`54×75`). Check both short and tall sprites before changing particle size.

## Bundled Reference Sheets (`build_spell_vfx.referenceSheet`)
- `spell_arcane_missile` — Directional head & wake (`16` × `20×20` cels, `100ms`/cel).
- `spell_buff_applied` — Application flash.
- `spell_frost_nova` — Expanding impact burst.
- `status_enchanted_aura` — Repeating attached aura.
- `status_frozen_ice` — Ice marks (match fitted silhouettes to approved capture).
- `status_shroud_veil` — Translucent veil cadence.

## Composing Clips in `build_spell_vfx`
Use `referenceSheet` or `animationCardKey` for a single sheet, or `clips` to assign per-role sources (`cast`, `head`, `wake`, `hit`, `aura`) from bundled sheets, Besprited documents (case-sensitive tag), or private `pngUrl` row-major grids (`columns`, `rows`, `frameCount`):

```json
{
  "cardKey": "spell_frost_bolt",
  "effectCategory": "PROJECTILE",
  "durationSeconds": 0.8,
  "caster": "Dryad",
  "target": "Dreadnaught",
  "previewOnly": true,
  "clips": [
    {"role": "cast", "referenceSheet": "spell_arcane_missile", "tag": "missile_cast_flare"},
    {"role": "head", "animationCardKey": "spell_frost_bolt", "tag": "flight"},
    {"role": "wake", "referenceSheet": "spell_arcane_missile", "tag": "missile_trail_mote"},
    {"role": "hit", "pngUrl": "<private PNG URL>", "columns": 2, "rows": 2, "frameCount": 3}
  ]
}
```

Use ≥ 600ms duration for projectiles/beams in whole 100ms ticks (10 FPS stepped). Place animated heads facing right with a stationary pivot and margin for rotation.

## Filmstrip & Telemetry Critique (`vfxPreview.metrics`)
- `texelToScreenRatio`: Verify hard edges at native pixel pitch.
- `effectToActorSizeRatio`: Target `0.4–1.6×` actor size (fix `oversized_effect` / `undersized_effect` via `startSize` or emitter shape patches).
- `visibleFlightFrames` / `apparentVelocityPxPerSec`: Projectiles must read across ≥ 3 distinct flight frames (never `static_projectile` or 1-frame teleport).
- `afterEndOccupiedPixels`: Must be `0` for one-shot spells (no `lingers_after_end`).
- `peakOpaqueActorPct` / `loopSeamChangedPixels`: Keep actor eyes/weapons/outlines readable under status auras and verify clean loop seams.
- Iterate with `previewOnly: true` (using `hierarchySpecOverride` + `hierarchyPatches` or Besprited cel edits) until warnings clear, then commit with `previewOnly: false`.
