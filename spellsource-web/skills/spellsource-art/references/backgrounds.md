# Spellsource Battlefield Background & Tile Guide

For a playable painting, follow [Blender and responsive layouts](battlefield-layout.md#finish-the-painting). Use `battlefield.artPath` for the native export. To omit backing cards or hex tiles and place ordered art around an actor, use [tiles and billboards](battlefield-layout.md#stock-placement-and-layered-scenery). These dimensions and override slots apply to an existing fixed skin or seamless ground tile.

## 1. Dimensions & Cover Resolutions
Spellsource renders actors and UI on a crisp `50 PPU` pixel grid (`FilterMode.Point`). Match one of two canonical formats:

| Asset Type | Native Pixel Canvas | Aspect | When to Use |
|---|---|---|---|
| **Full Illustrated Battleground** (`board.background`) | **`960 × 600` px** (canonical, matches *Battleground City* and *Swamp Battlefield*) or **`1088 × 640` px** (with 64 px extra on each side and 20 px above and below) | `16:10` or `17:10` | Custom themed arenas (plaza, saloon, swamp, dungeon, rooftop) |
| **Seamless Base Ground Tile** (`board.tile`) | **`32 × 16` px** (canonical `ground.png`, `2:1` dimetric) or **`64 × 32` px** / **`64 × 64` px** | `2:1` or `1:1` | Infinite `Image.Type.Tiled` coverage across any screen aspect ratio |

### Covering Modern Displays Without Stretching
- **Desktop `16:9`.** At 2×, a `960 × 600` canvas fills `1920 × 1200`. A centered `1920 × 1080` view crops 60 display pixels from both top and bottom. Use the larger canvas for extra bleed. Check the visible edges at the intended resolution and device pixel ratio, especially on ultrawide, 4:3 and portrait screens.
- **Pixel Pitch Consistency**: Never mix soft high-res paintings with `50 PPU` pixel sprites. Every background texel must sit on the same crisp integer pixel grid as the minions and heroes standing on it (`1×` native pixels upscaled cleanly with nearest-neighbor / `FilterMode.Point`).
- **ComfyUI Workflow**: Generate concept/layout at `1024 × 640` (`ideogram-4.6`), then convert/redraw on the exact native pixel grid (`960 × 600` or `64 × 32` tile) in Besprited or pixel-art pass — never ship raw blurred concept art directly as a background.

## 2. Flat Play Surface vs. Raised Perimeter Framing
A Spellsource battleground is strictly divided into two zones so characters, stat pills, targeting arrows, and spell effects remain effortlessly readable:

```
┌──────────────────────────────────────────────────────────┐
│  RAISED PERIMETER (top ~100–110 px: eaves, canopies,     │
│  walls, cliffs, lanterns, overhanging props)             │
│   ┌──────────────────────────────────────────────────┐   │
│ R │                                                  │ R │
│ A │           FLAT PLAY SURFACE (center)             │ A │
│ I │        Center ~660 × 380 px (x:150..810,         │ I │
│ S │        y:110..490 on a 960×600 canvas)           │ S │
│ E │                                                  │ E │
│ D │  Heroes, 7+7 minions, shadows, targeting arrows  │ D │
│   │  & spell VFX live here. MUST STAY FLAT & CALM.   │   │
│   └──────────────────────────────────────────────────┘   │
│  RAISED PERIMETER (bottom ~100–110 px: ledges, water     │
│  banks, deck railings, barrels, corner props)            │
└──────────────────────────────────────────────────────────┘
  Left/Right raised margins: ~140–150 px each side
```

- **Flat Play Surface (center `~660 × 380` px, about 69% of the width and 63% of the height)**:
  - **Allowed**: Flagstones, worn dirt/sand, cobbles, wood planks, low carpet, shallow still water, flat stepped circular stone dais rings, subtle floor cracks, faint carved sigils.
  - **Forbidden**: Vertical walls, tall pillars, standing furniture, high-contrast `#21215c` outlines, bright specular hotspots, or dense 1×1 noise. Keep local value contrast inside the flat play zone **`≤ 15%`**.
- **Raised Perimeter Framing (outer ~15–18% border & all four corners)**:
  - **Allowed**: Three-dimensional architectural framing (pagoda roofs, stone pillars, barred windows, overhanging fern/palm canopies, gnarled roots, wooden decks and stairs, hanging glowing lanterns, canal edges, saloon porches).
  - Keep raised silhouettes anchored outside the central minion lanes so they frame the arena and anchor the deck/graveyard/mana UI corners without ever occluding a minion or hero.

## 3. Colors, Value Budget & Textures
- **Value & Saturation Discipline**:
  - **Flat play surface**: Low-to-mid luminance (**18–38% luma**) and muted saturation (**15–35%**). Characters (45–85% luma), attack/health numbers, and bright spell VFX must pop effortlessly off the floor.
  - **Raised perimeter**: Can dip slightly darker (**10–28% luma**) with small, controlled warm/cool accent lights (e.g. pale blue paper lanterns, amber candle/saloon glow) strictly in the corners.
- **Shadow Hue**: Anchor darks in cool deep indigo/plum/slate (`#16162e`–`#242442`) or rich dark teal/umber matching Spellsource's `#21215c` ink palette. Avoid flat `#000000` black or muddy neutral grey.
- **Texture Craft**:
  - Paint broad, readable pixel clusters (`2–4 px` flagstone bevels, soft mottled turf patches, wood grain seams, quiet water bands).
  - **No 1×1 checkerboard noise** across the floor — high-frequency dither shimmers at HiDPI and destroys minion silhouette separation.
- **Lighting**: Match all Spellsource sprites with **upper-left directional light**; cast soft dark ground shadows from raised perimeter structures toward the lower-right.

## Match-wide art overrides

For a requested board skin, store a JSON string in `art.skinOverridesJson` on a `MISC_CONTENT`, `FORMAT` or game-rules setup card with `upsert_cards`. Preserve unrelated slots. Verify the override in a WebGL match and check that the original art returns on exit.

Any `slots`, `sprites` or `paths` mapping can also live inside `friendly` or `enemy`. These keys follow the local viewer. A matching side entry replaces the common entry for that target. An omitted entry falls back to the shared skin, then to the original art. Neutral UI uses only the shared skin. For example, this skin keeps both sides distinct even when they start with the same sprite.

```json
{"friendly":{"sprites":{"Dryad":"Floating Eye"}},"enemy":{"sprites":{"Dryad":"Cat"}}}
```

Use `slots` for `board.background`, `board.tile`, `board.podium`, `board.minion_card` (`42 × 25` px @ `50 PPU` dimetric pedestal card underneath battlefield minions), `mana.available`, `mana.used`, `mana.locked`, `card.frame`, `card.banner`, `icon.attack`, `icon.health`, `icon.armor`, `icon.end_turn`, `icon.deck`, `icon.gold` and `status.<name>`. Values can be sprite paths or objects with `sprite`, `color`, `imageType`, `pixelsPerUnitMultiplier` and `active`. Use `sprites` for built-in sprite names or `paths` for objects such as `Background/Layer 1`. The following object shows two slots before serialization.

```json
{
  "slots": {
    "board.background": {
      "sprite": "/art/<sha256>.png",
      "imageType": "Simple",
      "color": "#ffffff"
    },
    "board.tile": {
      "sprite": "/art/<sha256>.png",
      "imageType": "Tiled"
    }
  }
}
```
