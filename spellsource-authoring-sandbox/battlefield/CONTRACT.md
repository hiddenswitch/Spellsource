# Battlefield layout v1

The Workshop stores a frozen `matchSetup.battlefield` on the Play reply. It sends
`battlefieldJson` as a **string** on `connect_authoring_match` or
`load_visual_snapshot`, including reconnect. Absence means reset to the normal
board. Keep this presentation separate from gameplay, card frames and actor VFX.

Pass the finished opaque PNG as `battlefield.artPath` for stock geometry, or
supply a projected layout or manifest alongside it for custom geometry.
The 4× generator has its own resolution bounds. A finished PNG may be 16
through 8192 pixels per dimension, up to 32 MiB.

The wire object has `version: 1`, `width`, `height` (native pixel dimensions),
`base64Png` (opaque native PNG without prefix), `regions` (ordered array) and
optional `bytecodeB64` (server compiled Luau only). No paths, URLs or source in
the Unity command. Use one centered point-filtered grid for the board, its actors and the
hand. At a physical viewport W × H, Unity measures the integer pitch
`p = round(H / (100 * camera.orthographicSize))`. Draw the image at
`width*p` by `height*p`, with lower left
`(round((W-width*p)/2), round((H-height*p)/2))`. Crop excess, mirror uncovered
margins, and repeat very small textures when either axis needs over three copies.
At 1920×1080 the stock camera shows 960×540 source pixels at 2×. At
2048×1152 with a mouse it shows about 683×384 at 3×. A different canvas
changes the painted area, never the relative size of a character or prop.
Use the same safe viewport for drawing, hit targets, projection and VFX.
Round final positions once on the display grid.

Each region is `{name,x,y,width,height,scale}`. The center and full extents are
fractions of the source image with **bottom-left origin**, positive Y up. Scale
is a multiplier on normal gameplay size. Region order is fixed, viewer-relative.

1. `friendly_hero`, `friendly_minion_lane`, `friendly_hero_power`, `friendly_weapon`,
   `friendly_graveyard`, `friendly_deck`, `friendly_hand`, `friendly_mana`
2. The same eight with `enemy_` instead of `friendly_`
3. `end_turn`

For actors, place the base on the horizontal gameplay plane at the projected
anchor. Leave space above it for the visible sprite. The local hand keeps its
bottom pivot and safe-area compensation. Its center X, lower edge and width
set the resting tray, and the usual hand interaction raises it from there.
Keep the opposing hand, decks and graves attached to their actual game objects
so native hit tests and spell origins follow placement. On clear, release
the custom anchors and restore the stock floor and controller behaviour.

## Native interface

Call on board load, physical viewport or seat changes and either board count
changing. Use the existing sandboxed VM. Give it no private card data.
`ss_luau_run_board_layout(vm, code, code_len, input, input_len, output, output_len, err, err_cap)`
takes the same VM, bytecode, size_t lengths, status code and error convention as
the other Luau functions. Null code and length 0 select the default resolver.
Lengths for float arrays count floats.

* Input is 92 floats. First W, H, native width, native height, friendly count,
  enemy count. Then the 17 regions as x, y, width, height, scale. Last is the
  camera pitch. Legacy 91-float callers retain their original cover projection.
  In Luau, `ctx.pixelScale` is the pitch, `ctx.viewWidth` and `ctx.viewHeight`
  are W and H divided by that pitch.
* Output is 235 floats. The first 205 retain the original ABI. First 17 resolved viewport regions in the same format.
  Next 12 friendly then 12 enemy minion slots in board order, five floats each.
  Six visibility flags follow in friendly hero, friendly power, enemy hero,
  enemy power, friendly lane, enemy lane order. The last 24 flags correspond
  to the slots. Zero inherits, −1 hides, +1 shows. Legacy 205-float clients
  receive only the rectangles. Unused slots are zero.
  The slots already include the lane scale. Apply all
  resolved transforms together. On failure or unsupported counts use stock
  layout, remove the custom backdrop and report the error. Never break play.

The resolver tracks the centered painting while every region fits. On an axis
that would crop controls it reflows that axis to the original normalized layout.
Luau may refine regions before slot distribution and reshape individual slots.
Both callbacks use normalized viewport coordinates. See the art skill's
`references/battlefield-layout.md` for the author API.

## Backings, props and stock positions

Use `placement: "stock"` to keep Unity's actual responsive transforms and scales.
Custom placement (the original default) uses the projected rectangles.
Both support a `tiles` map of booleans by hero, hero_power or minion_lane region
name, such as `{"friendly_hero":false,"enemy_minion_lane":false}`.
A Luau layout patch can return `showTile` on those same regions. A slot
patch overrides its lane. With stock placement, only the visibility flags apply.
Hide just the plate and its shadow. Keep actors, stats, interaction and guards.

A view accepts up to 16 `billboards` with unique names. Supply
`{name,anchor,artPath,x,y,order}` to the Workshop. The wire replaces artPath
with base64Png. Use a single PNG, at most 256×256 and 256 KiB each, 1 MiB
total per view. Anchor at either side's hero or hero_power. Offset from the
anchor to the image center in native, Y-up sprite pixels, integers −256 to 256.
Order −999 to −1 places scenery behind the actor. Order 1 to 999 places
foreground detail above the actor. Use different orders on the same anchor.
The layers have no colliders. A replacement or cleared board releases them.

## Two seats and side-specific art

A board can also carry one optional `opposingView` with the same fields as
the main view. Both views are validated independently and frozen together.
Seat 1 uses the second view when present. A seat change selects the complete
image, anchors and compiled layout program again. In either view the near
side is `friendly`. An omitted alternate keeps the shared board.

In a match skin, optional `friendly` and `enemy` objects each accept the same
`slots`, `paths` and `sprites` sections as the shared skin. A side match wins
for that element. Common targets and unmatched elements retain their shared
mapping. The player uses current entity ownership and viewer-relative mounts.

## Unity scene captures

Use the Unity Editor menu **Spellsource → Battlefield → Export current board
for Blender** in Play Mode with a board mounted. The exported JSON contains
the camera basis, physical viewport, projected anchors and slots, packed
sprite PNGs with transformed plane corners, and transformed box corners.
This is a visual snapshot. It omits game rules, hidden card identities, hand
faces, text meshes, particle systems and shader postprocessing.

To refresh the shipped examples, run the Unity EditMode filter
`UnityBoardGuideTests;HandLayoutRecoveryTests.WorkshopBoard` and copy
`Logs/UnityBoard/<width>x<height>.json` to `boards/` and
`Logs/WorkshopBoard/1468x824-sparse.json` to `boards/sparse.json`.
Run `make_starter.py` with bpy 5.2 and the Aseprite CLI. This rebuilds
the packed scene and layered guide. The outlines are convex envelopes of
the default 42×25 minion bases and 45×22 hero trays, enlarged by two art
pixels in each direction. They map all full-rank captures back into a
painting on the common source grid. They do not predict every possible
custom layout, animation pose or screen aspect.
