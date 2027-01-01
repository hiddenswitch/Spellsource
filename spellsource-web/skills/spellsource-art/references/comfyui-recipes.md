# ComfyUI Presets & Custom Workflows

Use `run_comfy_workflow` in **preset mode** for standard generation, or pass a full `workflow` node graph when you need custom nodes.

## Starter Presets

| Preset | Model | Purpose | Required `images` |
| --- | --- | --- | --- |
| `krea2-pixel` | Krea 2 Turbo + `krea2-sprites-s8-vl-mix-latest.safetensors` | Default Spellsource `t2i` sprites (`544×544`, `8` Euler steps, CFG `1`, `PixelArtFixSprite`) | none |
| `krea2-pixel-ref` | Krea 2 Turbo + `TextEncodeQwenImageEditPlus` | Reference-conditioned `ref+t2i` sprites (no VAE) | `ref0` (optional `ref1`, `ref2`) |
| `krea2-battlefield` | Krea 2 Turbo + `krea2-illustrations-s4-sota` | [Playable venue](battlefield-layout.md), full-bleed opaque 4× | `layoutPath` beside `colored_sketch.png` |
| `flux3-pixel` | FLUX.3 Klein + pixel LoRA | Alternative sprites (`16` Euler steps, CFG `1`; end prompt with `Draw each art pixel as a square 8x8 block.`) | none |
| `moss_image-s16-c1024` | MOSS Image Base + 16× LoRA | `1024×1024` 16× sprites | none |
| `fibo2-s16-c1024` | Fibo 2 Dev + 16× LoRA | `1024×1024` 16× sprites | none |
| `ideogram-4.6` | Ideogram 4.6 | Concept art from a [minified JSON caption](ideogram-4-prompting.md) | none |
| `ideogram-4.6-edit` | Ideogram 4.6 + Snapback | Edit one picture with a minified `instruction_caption` JSON object | `source` |
| `ideogram-4` | Ideogram 4 | Concept art from a strict JSON caption (`references/ideogram-4-prompting.md`) | none |

## One tiny particle

Prefer guided Krea 2 for a distinctive 4–8 px key pose. Hand-place 1–3 px accents and draw the decay cels by hand. The service accepts limits from 1 to 8 for explicit generation studies.

Set `particleSize: 8` on either Krea preset for a maximum 8×8 painted mark. This selects `krea2-sprites-s8-vl-mix-final.safetensors`, a 128×128 canvas, keyed border and a fixed 16×16 native grid. For a 5×5 mark set `particleSize: 5` and keep the same canvas. [Start with one small PNG guide](vfx-runtime.md#tiny-fragments-and-krea-2) in `images.ref0` using `krea2-pixel-ref`. This mode seeds the latent from the guide at denoise 0.32. Plain `krea2-pixel` uses text alone and can produce empty mattes. Omit `cardKey`, `outputs`, `workflow` and `lora`.

The private `/api/art/generate` endpoint accepts the same `particleSize` with `positiveText` and optional `privateReference` upload URL. Particle requests return a job result with `particles` and only fitting `urls`. For `async: true` poll the returned status URL. The agent uses `run_comfy_workflow` for sandbox paths and an inline review strip.

## Preset Mode Overrides
Pass `preset`, `prompt`, and any optional overrides directly to `run_comfy_workflow`:
- `loraStep` / `loraRun` / `lora`: Sample Krea 2 at any published training step (`loraStep: 15400 | "latest" | "final"`, optional `loraRun` such as `"krea2-sprites-s8-vl-mix"`, `"krea2-sprites-s8-fit"`, or `"krea2-illustrations-s4-sota"`), or pass an exact `lora` filename. Call `inspect_comfy()` for run summaries or `inspect_comfy({ loraRun: "all" })` (add `refresh: true` for newly exported checkpoints) to list available `global_step` numbers. `/api/art/generate` also serves `GET /api/art/generate?loras=krea2` and accepts `loraStep`, `loraRun`, and `lora`.
- `batchSize`: `1..8` variations in one call.
- `width` / `height`: Use `128` for particles, `192` for tokens, `352` for small creatures, `544` for standard sprites or `1024` for giants.
- `seed`: Explicit integer seed (omit for a fresh random seed).
- `images`: Map of input node IDs (`ref0`, `source`, etc.) to a variation badge (`"A2"`), a private upload URL from this chat, or `"attached"`. Badges are enlarged to `8×8` blocks on a flat fuchsia matte; other pictures keep their size up to `2048px`.
- `backgroundSource` (`"border"` | `"none"`), `backgroundHex` (`"#ff00ff"` | `"#aaff00"`), `projection` (`"orthogonal"` | `"iso_2to1"`): Passed straight to `PixelArtFixSprite`.

## Custom Graph Rules
1. Call `inspect_comfy({ workflow: "<preset>" })` to start from a working graph, and `inspect_comfy({ query, nodes })` before adding any new node.
2. Link inputs with `["nodeId", outputSlot]`. Omit save/load/preview nodes; declare results in `outputs` (`pixel_art` from `PixelArtFixSprite` slot `0`, `concept_art`, or `text`).
3. Limits: 100 nodes, 2048px per side, batch size 8, 100 steps.
4. For `ideogram-4.6` and `ideogram-4.6-edit`, feed the [ordered caption](ideogram-4-prompting.md) directly to `CLIPTextEncode`. Omit bounding boxes. Keep `Ideogram46Snapback` on edits that should preserve untouched regions.
5. For `ideogram-4`, always write a valid JSON caption (`references/ideogram-4-prompting.md`) and match `width`/`height` on `sigmas` and `latent`.
