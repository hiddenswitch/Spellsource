# spellsource-art-mcp

100% binary-free, Apache-2.0 licensed Python MCP server for Spellsource pixel-art authoring:

- Clean-room `.aseprite` 1.3 binary reader/writer (`32bpp` RGBA & `8bpp` Indexed, nested `0x2004` groups, raw/linked/zlib `0x2005` cels, `0x2018` frame tags, `0x2019` palettes, and `0x2022` slices with `50 PPU` pivots & 9-patch centers).
- `art_ase_inspect`, `art_ase_view`, `art_ase_apply_ops` (with 50-step undo/redo & path-root confinement), `art_ase_export_unity_sheet`.
- `art_pixel_snap_and_fix`, `art_pixel_palettize`, `art_pixel_lint_rules`.
- `art_lora_enhance_prompt` (`-cv3` prompt distribution formatter & validator).
- `art_vfx_build_region_glow` (`EmitterSpec` v1) & `art_vfx_build_spell_hierarchy` (`ParticleHierarchySpec` v1.0).
