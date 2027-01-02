# Battlefield layout v1

The Workshop stores a frozen `matchSetup.battlefield` on the Play reply. It sends
`battlefieldJson` as a **string** on `connect_authoring_match` or
`load_visual_snapshot`, including reconnect. Absence means reset to the normal
board. Keep this presentation separate from gameplay, card frames and actor VFX.

The wire object has `version: 1`, `width`, `height` (native pixel dimensions),
`base64Png` (opaque native PNG without prefix), `regions` (ordered array) and
optional `bytecodeB64` (server compiled Luau only). No paths, URLs or source in
the Unity command. Use a point-filtered, centered, full-bleed cover under the
actors. For a viewport of W by H physical pixels draw art at
`s = max(W / width, H / height)`, offset by half the excess on each axis.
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

* Input is 91 floats. First W, H, native width, native height, friendly count,
  enemy count. Then the 17 regions as x, y, width, height, scale.
* Output is 205 floats. First 17 resolved viewport regions in the same format.
  Next 12 friendly then 12 enemy minion slots in board order, five floats each.
  Unused slots are zero. The slots already include the lane scale. Apply all
  resolved transforms together. On failure or unsupported counts use stock
  layout, remove the custom backdrop and report the error. Never break play.

The resolver tracks the cover projection while every region fits. On an axis
that would crop controls it reflows that axis to the original normalized layout.
Luau may refine regions before slot distribution and reshape individual slots.
Both callbacks use normalized viewport coordinates. See the art skill's
`references/battlefield-layout.md` for the author API.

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
640×360 painting using centered cover. They do not predict every possible
custom layout, animation pose or screen aspect.
