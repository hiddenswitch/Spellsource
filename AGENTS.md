# Spellsource

## Pixel art and visual feedback

Treat every request about art or appearance as a pixel-art request. This applies to cards, sprites, particles, icons, type, shadows, menus, layout, and backgrounds across Unity and the web. Use the existing game art and its pixel grid as the visual reference.

“Scale” means the ratio of source-art pixels to physical screen pixels. Measure it at the actual display size and device pixel ratio. Distinguish scale from the dimensions of a card, the portion of the frame the art occupies, particle count, and animation speed. Keep the pixel pitch consistent with the surrounding frame, preserve hard pixel edges, and align glyphs, icons, outlines, and shadows to the grid.

Verify visual changes with screenshots at the intended resolutions. For hand-card scale changes, compare the same art in the live hand and chat preview at equal displayed card widths. Test source sprites in two-pixel size increments up to the supported maximum, including Index Spark and an effect-only spell.
