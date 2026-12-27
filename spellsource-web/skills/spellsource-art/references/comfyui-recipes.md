# ComfyUI Presets & Custom Workflows

Use `run_comfy_workflow` in **preset mode** for standard generation, or pass a full `workflow` node graph when you need custom nodes.

## Starter Presets

| Preset | Model | Purpose | Required `images` |
| --- | --- | --- | --- |
| `krea2-pixel` | Krea 2 Turbo + `krea2-sprites-s8-vl-mix-latest.safetensors` | Default Spellsource `t2i` sprites (`544×544`, `8` Euler steps, CFG `1`, `PixelArtFixSprite`) | none |
| `krea2-pixel-ref` | Krea 2 Turbo + `TextEncodeQwenImageEditPlus` | Reference-conditioned `ref+t2i` sprites (no VAE) | `ref0` (optional `ref1`, `ref2`) |
| `flux3-pixel` | FLUX.3 Klein + pixel LoRA | Alternative sprites (`16` Euler steps, CFG `1`; end prompt with `Draw each art pixel as a square 8x8 block.`) | none |
| `moss_image-s16-c1024` | MOSS Image Base + 16× LoRA | `1024×1024` 16× sprites | none |
| `fibo2-s16-c1024` | Fibo 2 Dev + 16× LoRA | `1024×1024` 16× sprites | none |
| `ideogram-4.6` | Ideogram 4.6 + MagicPrompt | Plain-language concept art | none |
| `ideogram-4.6-edit` | Ideogram 4.6 + Snapback | Targeted edit of one existing picture | `source` |
| `ideogram-4` | Ideogram 4 | Concept art from a strict JSON caption (`references/ideogram-4-prompting.md`) | none |

## Preset Mode Overrides
Pass `preset`, `prompt`, and any optional overrides directly to `run_comfy_workflow`:
- `lora`: Override the installed LoRA filename (call `inspect_comfy()` to see available checkpoints such as `krea2-sprites-s8-vl-mix-latest.safetensors`).
- `batchSize`: `1..8` variations in one call.
- `width` / `height`: Canvas dimensions (e.g. `544`, `352`, `192`, `1024`).
- `seed`: Explicit integer seed (omit for a fresh random seed).
- `images`: Map of input node IDs (`ref0`, `source`, etc.) to a variation badge (`"A2"`), a private upload URL from this chat, or `"attached"`. Badges are enlarged to `8×8` blocks on a flat fuchsia matte; other pictures keep their size up to `2048px`.
- `backgroundSource` (`"border"` | `"none"`), `backgroundHex` (`"#ff00ff"` | `"#aaff00"`), `projection` (`"orthogonal"` | `"iso_2to1"`): Passed straight to `PixelArtFixSprite`.

## Custom Graph Rules
1. Call `inspect_comfy({ workflow: "<preset>" })` to start from a working graph, and `inspect_comfy({ query, nodes })` before adding any new node.
2. Link inputs with `["nodeId", outputSlot]`. Omit save/load/preview nodes; declare results in `outputs` (`pixel_art` from `PixelArtFixSprite` slot `0`, `concept_art`, or `text`).
3. Limits: 100 nodes, 2048px per side, batch size 8, 100 steps.
4. For `ideogram-4.6`, keep the magic-prompt LoRA only on the caption encoder (not the image encoder) and remove `Ideogram46Snapback` for a full restyle.
5. For `ideogram-4`, always write a valid JSON caption (`references/ideogram-4-prompting.md`) and match `width`/`height` on `sigmas` and `latent`.
