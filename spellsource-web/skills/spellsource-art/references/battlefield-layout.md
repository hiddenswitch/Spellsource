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

Request `inspectPng` for `/workspace/artifacts/court/board.png` and `/workspace/artifacts/court/overview.png`. Use `snapshot="sparse"` for two friendly units and one enemy, a listed size for a full board, or the path of an exported Unity scene JSON. Add `background="/workspace/artifacts/my-board.png"` to try any painting with centered cover. Use `guides=False` for an unobstructed shot. Save edits before calling `shot`, which reopens the saved file. Each new scene replaces the working Blender scene.

- Start with the widest measured rank. The 1280×720 fixture fits seven per side. The center-to-center span along the longer rank is about 321 game pixels. The camera is orthographic. One Blender unit is one Unity unit, or 50 source pixels. In Blender, X and Y follow Unity X and Z, and Z is height. Keep the slab at Z = 0.
- The mint and coral outlines reserve the friendly and enemy bases across the seven measured screens. Keep these areas flat. They include a two-texel allowance. Allow extra headroom above bases for actor silhouettes. Yellow wires in the overview are real Unity box colliders. The separate `GameplayAnchors` collection has 17 editable placement guides. The original anchors are available in each object's `unity_anchor_px` property.
- The sprite and hit-box objects have `unity_path` properties. Use the Blender MCP to inspect world positions or move scenery. Text, hand faces, shader effects and moving particles are omitted. The snapshot is a spatial reference. Test play in Unity after moving anchors or changing the layout program.
- Ready-made files live at `/opt/battlefield/tools/starter/board.blend` and `/opt/battlefield/tools/starter/safe-regions.aseprite`. The source captures live under `/opt/battlefield/tools/boards/`. Copy files into a fresh artifact path before editing. For Besprited, copy the guide to a unique basename directly in `/workspace/artifacts/` and open it using `besprited_open` with that file path. Paint on the empty layer. The gold guides mark the hands, controls and piles of the widest view. Hide the guides for export.
- Use `board.render(scene)` to export a clean sketch from the saved geometry. It excludes reference images, actors and colliders. Use a full-rank fixture for the 16-aligned export sizes. Keep the default in-game placement by leaving out `battlefield` on Play. For a custom layout verify the slot program against the guides. The default distributor uses horizontal lanes.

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

- Choose both guide dimensions in multiples of 16 from 256 through 2560. At 4×, 2048×1152 gives 512×288 native pixels. Other useful canvases include 1280×1024, 1920×1088, 2560×1472 and 2048×2048.
- `board.marker(name, x, y, width, height, scale=1)` makes a hidden guide rectangle in GameplayAnchors. `board.on_floor(x,y)` converts camera fractions to world coordinates. You can also tag a hidden Empty with the exact name and normalized custom properties `width`, `height` and optional `scaleMultiplier`.
- Use every name in `board.REGIONS`. Each side, `friendly_` and `enemy_`, has `hero`, `minion_lane`, `hero_power`, `weapon`, `graveyard`, `deck`, `hand` and `mana`. There is also one `end_turn`. Friendly means the local viewer.
- Coordinates run 0–1 from the bottom left, Y up. Each region has a center `x,y`, full `width,height` and a multiplier `scale` on normal game size. Move the guides in Blender and inspect the projected bounds. Check the hand, both hero powers, deck counters and the end-turn target against nearby scenery.

Plan around how the pieces move. The lane and hero anchors locate the bases. Leave room above them for tall silhouettes and floating damage. The friendly tray opens upward from the lower edge of its rectangle. On a wide court, give the champion a position beside the hand so raising the middle card keeps the hero visible. On a tall screen the same two elements can stack. Keep a clear path from each hand into the lane and leave the outer slots free of the end-turn and pile hit targets. Try a full row and a raised card before deciding the margins are generous enough.

The deck guide centers the visible count token. Its animation needs clear space toward the hand. On portrait screens try moving the graves away from the outer fighters and widening the ranks first. On short screens check tall weapons against the opposite row. The starter reserves vertical space by stepping down a whole display pixel per source pixel when needed. Measure the result at the actual device pixel ratio.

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

The preset uses `krea2-illustrations-s4-sota`, latest by default. Supply a numeric `loraStep` to pin a checkpoint. It conditions on the colored sketch through Qwen vision, uses automatic shift and eight Euler steps, then snaps the 4× lattice with background removal off. The native PNG is fully opaque. Inspect it at 1× and an integer zoom. Diffusion can move a wall. Check the real surface against all guides. Refine the blockout and regenerate when the geography moves. Use the returned `artPath` for inspection and `manifestPath` for Play. The manifest binds the PNG digest, projection, guide digest, prompt, seed and checkpoint name.

## Reflow with Luau

Use the exported regions alone for a simple board. The native resolver follows a centered cover crop. On an axis where any control would be cut it reflows all regions on that axis to their original normalized positions. Use a Luau file to refine this behavior. Never scale the art unevenly. Check that mobile crops still show recognizable terrain.

The module returns `layout`, `slot` or both. Each resize, seat switch or change in lane counts starts fresh. Read-only `ctx` has physical `width`, `height`, `aspect`, native `artWidth`, `artHeight`, `friendlyCount`, `enemyCount` and viewport `regions` by name. There are no private cards or game actions. Return partial region tables with finite numbers, positive extents and scale in 0.125–4. All rectangles must fit. Keep gameplay size legible at normal pixel pitch.

```lua
return {
    layout = function(ctx)
        if ctx.aspect >= 1 then return {} end
        local hand = {width = 0.85, scale = 0.9}
        return {friendly_hand = hand, enemy_hand = hand}
    end,
    slot = function(ctx, side, i, count, rect)
        local t = (2*i - count - 1) / math.max(1, count - 1)
        local arc = (side == "friendly" and -1 or 1) * t*t * 0.012
        return {y = rect.y + arc, scale = rect.scale * math.min(1, 7/count)}
    end,
}
```

`layout` runs before distribution. The resolver centers each row using its revised lane. `slot` sees the revised regions, side, one-based index, count and proposed slot. Return nil for unchanged slots. Preserve board order and space for selection outlines and hits. Counts from zero through twelve are supported by the resolver. The match rules determine legal board capacity.

## Stage the result

Build a fitting `manage_game_session` `start_match` scenario using verified project or catalogue cards. Include this field **beside** `scenario`, substituting the exact returned path.

```json
{"battlefield":{"manifestPath":"/workspace/artifacts/<returned-manifest>.json","luauPath":"/workspace/artifacts/tides/layout.luau"}}
```

Omit `luauPath` for defaults. For guide-only edits, set `battlefield.layoutPath` to a revised export with the same sketch digest. Fix validation errors before presenting Play.

Inspect coverage, warnings and the private strip of desktop, tablet, portrait and landscape views. Gold marks controls, mint marks friendly slots and coral marks enemy slots. Check that both ranks stay on the floor and leave space for targeting. Include a sparse position and a crowded one when the geometry is unusual. Only a real Unity playtest verifies actor sizes, targeting and occlusion. The reply keeps the checked board intact. To revise it, edit the sources and stage a new Play reply.

## Two viewpoints

The default painting, regions and compiled Luau work for both seats. To look back across an asymmetric venue, pass a second complete view in `battlefield.opposingView` with its own `manifestPath` and optional `layoutPath` and `luauPath`. Player 1 sees that view. Keep `friendly_*` nearest the viewer in both views. Check both registration strips. For a sprite that changes with ownership, use the [side-specific skin](backgrounds.md#match-wide-art-overrides).
