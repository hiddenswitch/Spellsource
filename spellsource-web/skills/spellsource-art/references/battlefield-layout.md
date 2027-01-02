# A custom playable battlefield

Use this when the arena or the arrangement of game pieces is part of the requested design. For a matchup, hand or example screenshot, start with the cards and the position in `live-playtest-and-rebalance`. A new venue still needs a playable position. Keep the blockout, guide and diagnostic views private during iteration. Present the finished board through the usual **Play** action.

## Inspect Unity geometry in Blender

For planning, use `run_workspace_python` with `runtime: "blender"`. These are snapshots of the mounted Unity game, with the visible 3D sprite cels packed into the file. No WebGL session is needed. Pick a fresh output directory.

```python
import battlefield as board
print(board.unity_views())  # physical pixels, DPR, side counts and 50 PPU rank span
scene = board.from_unity("/workspace/artifacts/court", snapshot="widest")
board.shot(scene)
board.shot(scene, overview=True, collision=True)
```

Request `inspectPng` for `/workspace/artifacts/court/board.png` and `/workspace/artifacts/court/overview.png`. Use `snapshot="sparse"` for two friendly units and one enemy, a listed size for a full board, or the path of an exported Unity scene JSON. Add `background="/workspace/artifacts/my-board.png"` to try a painting on the same pixel grid as the actors. Use `guides=False` for an unobstructed shot. Save edits before calling `shot`, which reopens the saved file. Each new scene replaces the working Blender scene.

- Start with the widest measured rank. Read the first entry of `board.unity_views()` for the largest measured span between the outermost units. A full rank fits seven per side. The camera is orthographic. One Blender unit is one Unity unit, or 50 source pixels. In Blender, X and Y follow Unity X and Z, and Z is height. Keep the slab at Z = 0.
- The mint and coral outlines reserve the friendly and enemy bases across fourteen measured screens. Keep these areas flat. They include a two-texel allowance. Allow extra headroom above bases for actor silhouettes. Yellow wires in the overview are real Unity box colliders. The separate `GameplayAnchors` collection has 17 editable placement guides. The original anchors are available in each object's `unity_anchor_px` property.
- The sprite and hit-box objects have `unity_path` properties. Use the Blender MCP to inspect world positions or move scenery. Text, hand faces, shader effects and moving particles are omitted. The snapshot is a spatial reference. Test play in Unity after moving anchors or changing the layout program.
- Ready-made files live at `/opt/battlefield/tools/starter/board.blend` and `/opt/battlefield/tools/starter/safe-regions.aseprite`. The source captures live under `/opt/battlefield/tools/boards/`. Copy files into a fresh artifact path before editing. For Besprited, copy the guide to a unique basename directly in `/workspace/artifacts/` and open it using `besprited_open` with that file path. Paint on the empty layer. The gold guides mark the hands, controls and piles of the widest view. Hide the guides for export.
- Use `board.render(scene)` to export a clean sketch from the saved geometry. It excludes reference images, actors and colliders. Use a full-rank fixture for the 16-aligned export sizes. Use `placement:"stock"` to keep the default in-game placement with your own art. For a custom layout verify the slot program against the guides. The default distributor uses horizontal lanes.

## Block out the venue

Decide where the action happens before modeling the edges. In a tidal court, stairs explain the entrances and low walls hold the water back. A dim compass in the floor marks the middle without competing with a target ring. Keep the slab at Z = 0, quiet behind both ranks. Reserve raised silhouettes and strong contrast for the perimeter. A narrow bridge needs space for seven opponents at once. If the space is too tight, widen its deck or curve the ranks before shrinking the pieces.

Use `run_workspace_python` with `runtime: "blender"` for a 75-second offline Python 3.13 process with bpy, Blender 5.2.1, NumPy, Pillow, OpenEXR and Blender Lab MCP. Omit runtime for normal art, Besprited and spell VFX. Save sources in a fresh directory. The starter is an editable example of the complete process.

```python
import battlefield as board
folder = board.init("/workspace/artifacts/tides")
print(folder)  # edit courtyard.py and layout.luau in place
```

Edit the copied Python to design this venue. Run it with the same interpreter. Request `inspectPng: ["/workspace/artifacts/tides/colored_sketch.png"]` on the call. The starter saves the scene, then renders a new guide and `layout.json`.

```python
import subprocess, sys
subprocess.run([sys.executable, "-I", "/workspace/artifacts/tides/courtyard.py"], check=True)
```

For a new scene use `board.camera(width=2048, height=1152, span=20, tilt=28)` on an empty scene. Tilt is degrees from overhead, 0–35. Set `dimetric=True` for the 30° elevation, 45° azimuth view. In that view (+X,+Y) goes right, (−X,+Y) goes up. Use one simple local color per mesh. Set the Principled BSDF base color explicitly. The renderer uses one CPU Cycles sample, object IDs, albedo, normal and depth to draw three tones and 1 px contours. The camera stays fixed.

- Match the stock city with a **3840×2400** guide at 4× for **960×600** native pixels. Use 3840×2160 for a 960×540 full-width desktop frame. A 2048×1152 draft gives 512×288 native pixels and covers less of the board. Use multiples of 16 from 256 through 3840, at most 9,216,000 pixels total. Use a smaller draft if the worker runs out of memory and disclose the actual size.
- `board.marker(name, x, y, width, height, scale=1)` makes a hidden guide rectangle in GameplayAnchors. `board.on_floor(x,y)` converts camera fractions to world coordinates. You can also tag a hidden Empty with the exact name and normalized custom properties `width`, `height` and optional `scaleMultiplier`.
- Use every name in `board.REGIONS`. Each side, `friendly_` and `enemy_`, has `hero`, `minion_lane`, `hero_power`, `weapon`, `graveyard`, `deck`, `hand` and `mana`. There is also one `end_turn`. Friendly means the local viewer.
- Coordinates run 0–1 from the bottom left, Y up. Each region has a center `x,y`, full `width,height` and a multiplier `scale` on normal game size. Move the guides in Blender and inspect the projected bounds. Check the hand, both hero powers, deck counters and the end-turn target against nearby scenery.

Plan around how the pieces move. The lane and hero anchors locate the bases. Leave room above them for tall silhouettes and floating damage. The friendly tray opens upward from the lower edge of its rectangle. On a wide court, give the champion a position beside the hand so raising the middle card keeps the hero visible. On a tall screen the same two elements can stack. Keep a clear path from each hand into the lane and leave the outer slots free of the end-turn and pile hit targets. Try a full row and a raised card before deciding the margins are generous enough.

The deck guide centers the visible count token. Its animation needs clear space toward the hand. On portrait screens try moving the graves away from the outer fighters and widening the ranks first. On short screens check tall weapons against the opposite row. Use the physical buffer and device pixel ratio for every measurement.

### Inspect or refine the saved scene

The headless CLI is `blender --background --factory-startup --disable-autoexec`. For several operations on one scene, use `board.mcp`. It starts its own loopback Blender, exposes the official tools over stdio, and closes after the batch. `board.mcp(scene)` lists tool names. Save intentional edits explicitly. Inspect scene data in headless mode and use the camera render for visual review.

```python
import battlefield as board
scene = "/workspace/artifacts/tides/courtyard.blend"
print(board.mcp(scene, ("get_object_detail_summary", {"name": "friendly_minion_lane"}),
                ("execute_blender_code", {"code": "import bpy\nresult = {'camera': bpy.context.scene.camera.name}"})))
# After modifying the saved .blend, reproject without rebuilding the scene.
print(board.render(scene)["regions"])
```

## Paint the full surface

Call `run_comfy_workflow` once the sketch has the right shapes and clear lanes. Describe the scene, flat playable center, material hierarchy and perimeter lighting. The preset supplies the camera-specific training prefix, guide at its original size and exact dimensions. Keep units, UI, text and indicators out of the painting.

```json
{
  "preset": "krea2-battlefield",
  "layoutPath": "/workspace/artifacts/tides/layout.json",
  "seed": 275122,
  "prompt": "a deserted tidal temple court at dusk. Open level mauve flagstones with fine worn seams, a faint compass rose and a few petals. Four octagonal shrines with glazed verdigris roofs, brass spires and gold windows at the edges. Warm sandstone quays, cypress trees and deep jade water in the side channels. No figures, lettering or interface."
}
```

The preset uses `krea2-illustrations-s4-sota`, latest by default. Supply a numeric `loraStep` to pin a checkpoint. It conditions on the colored sketch through Qwen vision, uses automatic shift and eight Euler steps, then snaps the 4× lattice with background removal off. The native PNG is fully opaque. Inspect it at 1× and an integer zoom. Diffusion can move a wall. Check the real surface against all guides. Repair local drift in layers. Regenerate when the whole composition fails. Use the returned `manifestPath` for the unedited export and custom projection. The manifest binds the PNG digest, projection, guide digest, prompt, seed and checkpoint name.

## Finish the painting

Do this pass yourself after generation and after each requested revision. Keep the full-resolution master and an editable layered copy.

1. **Measure.** The stock city is 960×600 at 50 source pixels per Unity unit. A normal standing person of 170 cm is roughly 60 visible pixels tall, ignoring transparent margins. A chair seat is about 40 pixels wide. In the Blender runtime, use `g = board.scale_guide("1920x1080", canvas=(1024,576))` with the actual finished size. Multiply a height in cm by `g["native_px_per_cm"]` for its painted height. Check `native_seat_width` against a hero. Project floor distances with `board.on_floor` in the blockout. A dimetric floor recedes at 2:1. Keep actors at normal size.
2. **Compare.** Check the native painting at 1× and integer zoom. At 1920×1080 every art pixel covers 2×2 physical pixels. A 1024×576 painting shows its middle 960×540, with 32 pixels cropped at each side and 18 at top and bottom. The whole scene can zoom to 3× at 2048×1152. A smaller source exposes reflected edges. Use `g["visible_native"]` (left, top, right, bottom) to find the visible crop. Keep important objects inside it. If detail is missing, recover the original export. Upsampling a small draft leaves large blocks.
3. **Move whole objects.** Select the existing prop, including its outlines, interior colors, highlights and feet. Keep the cast shadow on a separate layer. Clear the old object and shadow, restore the floor pattern, move and re-ground them. Preserve distinctive forms and the requested arrangement. For a hero seated behind a sofa, paint the back into the room and place the front edge over the hero as a billboard. Keep badges and click targets clear.
4. **Check edges.** In the Blender runtime use `import jaggies` then `r = jaggies.scan(path, colors=32, contrast=24)`. Inspect `len(r["findings"])` and a few entries. Coordinates start at the top left. Color pairs include interior borders and silhouettes. Use `colors=0` for an exact palette. For more than 1,048,576 pixels scan overlapping crops and add the crop offsets. Repair accidental one-pixel bumps and reversals in staircase lengths. Preserve deliberate texture, corners and details. Rescan the same areas and inspect visually.
5. **Recompose.** Check `board.from_unity(..., background=path)` on sparse, full, portrait and widest boards. Inspect front and back order, shadows and controls. Move any collisions and repeat the checks. Test both seats in Play. The preview size menu can change framing without restarting. Only offer the verified export, and state what was actually checked.

## Stock placement and layered scenery

Krea’s 4× sketch and the finished playable file have separate limits. Play accepts an independent opaque PNG from 16 to 8192 pixels per side, up to 32 MiB. Use this field beside `scenario` for the actual finished artwork.

```json
{"battlefield":{
  "artPath":"/workspace/artifacts/room/final.png",
  "placement":"stock",
  "tiles":{"friendly_hero":false,"friendly_hero_power":false,"friendly_minion_lane":false,"enemy_minion_lane":false},
  "billboards":[{"name":"Sofa lip","anchor":"friendly_hero","x":0,"y":-6,"order":2,"artPath":"/workspace/artifacts/room/lip.png"}]
}}
```

With just `artPath`, Unity retains stock placement. For custom anchors include the matching `layoutPath` or `manifestPath` and keep the projected aspect ratio. For same-size retouching `board.retouch(manifest, art, destination)` also writes a fresh manifest. An existing Play reply keeps its pinned pixels. Stage a new reply after editing.

Use a boolean per side and region for constant visibility. Hiding a minion lane's backing removes its base and shadow while preserving the actor, stats, guard and input. For a conditional exception put a file at `luauPath`. A `layout(ctx)` result can set `friendly_hero_power={showTile=ctx.aspect<1}`. A `slot(ctx,side,i,count,rect)` result of `{showTile=true}` overrides the lane for that one minion. In stock mode only visibility changes apply.

Anchor up to 16 transparent PNGs to either side’s hero or hero_power. Positions are image centers relative to the anchor in source pixels at 50 PPU, Y up, each axis −256 to 256. Give each layer a unique name and each order at that anchor a unique value. Orders −999 to −1 sit behind the actor, 1 to 999 in front. Each layer fits 256×256 and 256 KiB, with 1 MiB total per view. Use flat paint for distant details. Layers have no hit boxes.

## Reflow with Luau

Use the exported regions alone for a simple board. Unity centers the painting on the actor grid. It reflows an axis to the original normalized positions if any projected rectangle would be cropped. For placement relative to furniture, use the paint's native coordinates and a deliberate fallback when the prop leaves the screen. For example, to place the deck beside a monitor at (u,v) from the upper left, start with `x=.5+(u-ctx.artWidth/2)/ctx.viewWidth` and `y=.5-(v-ctx.artHeight/2)/ctx.viewHeight`. Switch to the outer rail before the deck touches the edge.

The module returns `layout`, `slot` or both. Each resize, seat switch or change in lane counts starts fresh. Read-only `ctx` has physical `width`, `height`, `aspect`, `pixelScale` (physical pixels per source pixel), `viewWidth` and `viewHeight` (visible dimensions in source pixels), native `artWidth`, `artHeight`, `friendlyCount`, `enemyCount` and viewport `regions` by name. There are no private cards or game actions. Return partial region tables with finite numbers, positive extents and scale in 0.125–4. All rectangles must fit. Keep gameplay size legible at normal pixel pitch.

Copy `/opt/spellsource-examples/spellsource-art/references/responsive-room.luau` for a complete example. Adapt the coordinates to the actual room. This fragment centers a sparse line at the same spacing as a full one.

```lua
local function slot(ctx, side, i, count, rect)
    local lane = ctx.regions[side.."_minion_lane"]
    local step = math.min(46, (lane.width*ctx.viewWidth-40)/math.max(1,count-1))
    local dx = (i-(count+1)/2)*step
    return {x=lane.x+dx/ctx.viewWidth, y=lane.y+dx*.5/ctx.viewHeight,
            width=math.min(42,step)/ctx.viewWidth, height=25/ctx.viewHeight, scale=1}
end
return {slot=slot}
```

`layout` runs before distribution. The resolver centers each row using its revised lane. `slot` sees the revised regions, side, one-based index, count and proposed slot. Return nil for unchanged slots. Preserve board order and space for selection outlines and hits. Counts from zero through twelve are supported by the resolver. The match rules determine legal board capacity.

## Check the playable layout

- Work in visible source pixels. Measure the actual nontransparent silhouette from its foot, including tall hair and props. A 40×60 person occupies roughly one seat. Allow for the health badge below the hero and the outward stat trays on both ranks. A 2:1 rank of seven with spacing 46 rises 138 pixels from end to end. Budget this before setting the two lane heights. `rect` is already distributed, so use the revised lane center when computing a new row.
- At 1920×1080 check the full painting. Also try 1536×864, 1921×1080 and 2048×1152 where a whole step in pitch can leave much less floor. Keep both ranks parallel and reduce the rise or stagger seats before shrinking a person. A large mouse hand needs a scale-1 tray at least 172 source pixels tall, 640 wide and enough width for its count. Reserve 174 high and test a raised card. On shorter boards leave about 94 for the compact hand.
- On a tablet or landscape phone keep the enemy fan clear of heads, point totals and both piles. In tall portrait, stack the heroes above and below the ranks. Stagger crowded rows with enough vertical clearance for the tallest figure. Keep the log arrows and End Turn away from the outer fighters. Switch back to desktop without restarting.
- Change sizes in one live Play, including Fit chat → Portrait → Desktop. During a resize the canvas can change a frame before the zoom. If the floor is too small for the narrowest arrangement, return `{}` from `layout` and `nil` from `slot` to use the saved guides for that frame. Check that the painting stays visible and the next size restores the scripted anchors.
- Check empty, 2 vs 1, 2 vs 2, full and reversed seats. Count the visible units. Compare feet, silhouettes and hit targets against the furniture. Check both powers, mana, weapons, piles and hand edges. Move the entire offending group, run the checks again, and review the new image. When a crop hides a recognizable object, relocate the anchor or supply a different composition. Keep props in the agreed arrangement unless the user asks to move them.

## Stage the result

Build a fitting `manage_game_session` `start_match` scenario using verified project or catalogue cards. Include this field **beside** `scenario`, substituting the exact returned path.

```json
{"battlefield":{"manifestPath":"/workspace/artifacts/<returned-manifest>.json","luauPath":"/workspace/artifacts/tides/layout.luau"}}
```

Omit `luauPath` for defaults. For guide-only edits, set `battlefield.layoutPath` to a revised export with the same sketch digest. Fix validation errors before presenting Play.

Inspect coverage, warnings and the private strip of desktop, tablet, portrait and landscape views. Gold marks controls, mint marks friendly slots and coral marks enemy slots. Check that both ranks stay on the floor and leave space for targeting. Include a sparse position and a crowded one when the geometry is unusual. Only a real Unity playtest verifies actor sizes, targeting and occlusion. The reply keeps the checked board intact. To revise it, edit the sources and stage a new Play reply.

### Compare against a saved Play

For a private, reversible test on an existing draft, save the normal start_match input as a JSON file under `/workspace/artifacts`. Use the same `battlefield` field as above. When the original reply's tool call ID and thread URL are available, append `#board=TOOL_CALL_ID&file=room/play.json` to that URL, using the real ID and the URL-encoded relative artifact path. The owner sees **Play workspace board** beside the original Play. Only the board is read from the file. The original scenario, revision and thread remain intact. Refresh after edits. To share a frozen copy, stage a new Play reply.

## Two viewpoints

The default painting, regions and compiled Luau work for both seats. To look back across an asymmetric venue, pass a second complete view in `battlefield.opposingView` with its own `artPath` or `manifestPath` and any layout, layers and visibility rules it needs. Player 1 sees that view. Keep `friendly_*` nearest the viewer in both views. Check both registration strips. For a sprite that changes with ownership, use the [side-specific skin](backgrounds.md#match-wide-art-overrides).
