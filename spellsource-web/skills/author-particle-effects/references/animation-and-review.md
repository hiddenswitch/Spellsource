# Animation sheets and screenshot critique

The bundled Aseprite documents are from the pinned client’s [Status Effects/Particles collection](https://github.com/hiddenswitch/Spellsource-Client/tree/14d24d65/Assets/Textures/Pixel/Status%20Effects/Particles). Select one by its exact stem as build_spell_vfx.referenceSheet. The packer reads the editable bytes and embeds point-sampled inline texture data in the saved hierarchy. A project-saved animation can be selected instead with animationCardKey.

| Sheet | Useful visual reference |
| --- | --- |
| spell_arcane_missile | Directional head and wake. Sixteen 20×20 cels, 100 ms per cel. |
| spell_buff_applied | Application flash. |
| spell_frost_nova | Expanding impact. |
| status_enchanted_aura | Repeating attached aura. |
| status_frozen_ice | Original ice marks. Match game-fitted Frozen silhouettes to the approved battle capture. |
| status_shroud_veil | Translucent veil design and repeat cadence. |

For private generated frames, pass the returned owner URL as edit_aseprite_asset.referenceImage. Use operation art_pixel_snap_and_fix with opArguments.scale matching the actual integer enlargement, or art_pixel_lint_rules. Inspect at native zoom after snapping. Preserve deliberately detached sparks, intentional transparent areas and animation registration. The output remains private. Use the project's Besprited document for manual cel editing. Submitted doc operations should be a single named, undoable edit with a frame and layer. Inspect the actual cel after each batch.

Follow the Blender viewport review pattern: change a specific property, request an image of the same scene and camera, inspect it, then decide the next operation. Use native game captures for timing and composition. When the designer opens the artwork in Besprited, call `edit_aseprite_asset` with `cardKey: "active", operation: "besprited_capture", opArguments: {}`. Inspect the returned native viewport. To modify the live cel, call the same tool with `operation: "besprited_paint"` and source-pixel coordinates such as `{"frame":0,"layer":0,"pixels":[{"x":6,"y":8,"rgba":[226,242,255,255]}]}`. Omit frame and layer to use the designer’s selection. A paint is one undoable operation and saves the layered document. Inspect the returned PNG at the same camera and zoom, name an actual discrepancy, and adjust the next pass. The capture's private `workspacePath` is available to workspace tools and pixel analysis. Supply the returned `asset` in opArguments if several editors are open.

- Capture a baseline and new revision with the same seed, board, actors, camera, zoom and dimensions. Check source at cast, near/mid/far flight, arrival, impact peak, and a frame after the tail expires. Record the source and target identities. Include two distinct targets if the spell can hit several actors.
- For statuses, capture before application, while active on friendly and enemy actors of different sizes, after refresh, after removal and on the next pooled actor. Keep hero, pedestals, stat numbers and neighboring units visible to reveal occlusion or drift.
- Judge particle texel size separately from the overall emitter footprint. Keep speed and lifetime stable while correcting size. Check that the silhouette reads at the actual inline desktop resolution, with a flight head ahead of its wake, a distinct impact, and room around the card footer.
- build_spell_vfx returns an illustrative emitter diagram and, when the renderer is available, a native hand capture at its fixed simulation point. inspect_project_and_catalogue.renderCardKeys repeats the hand capture without writing another revision. Hand captures measure hand art. A signed-in match and actual WebGL frames establish battlefield behavior. A recorded timing sequence or an uploaded capture may be compared directly in the next model turn.
