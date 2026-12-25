---
name: author-comfyui-workflows
description: >-
  Generate sprites with Krea 2 (krea2-pixel for t2i and krea2-pixel-ref for ref+t2i using the promoted krea2-sprites-s8-fit step 35761 LoRA), FLUX.3, MOSS Image, or Fibo 2. Make concept art with Ideogram 4 and 4.6, edit pictures, turn a concept into a pixel-art sprite, and
  write custom ComfyUI graphs with the exact nodes and models installed. Activate when the designer asks
  for concept art, a painted or photographic reference, lettering in a picture, a picture edit, or an
  image pipeline the sprite tools do not offer.
---

# Author ComfyUI workflows

`generate_card_art_variations` and `generate_card_set_art` are the shortest path to a card sprite. Use this guide when the picture needs another model, an edit, or control over the graph.

## Choose a model

| Need | Workflow | Prompt |
| --- | --- | --- |
| Main Spellsource sprites (`t2i`) | `krea2-pixel` | Describe a 64×64 sprite drawn at 8× on a flat, contrasting background |
| Main Spellsource sprites with a reference image (`ref+t2i`) | `krea2-pixel-ref` | Describe the sprite and how to use `images.ref0` (encoded via `TextEncodeQwenImageEditPlus`) |
| Alternative FLUX.3 sprites | `flux3-pixel` | One paragraph of plain description |
| MOSS Image sprites | `moss_image-s16-c1024` | Describe a 64×64 sprite at 16× scale |
| Fibo 2 sprites | `fibo2-s16-c1024` | Describe a 64×64 sprite at 16× scale |
| Concept art with a set layout, exact colors or lettering | `ideogram-4` | A JSON caption you write |
| Concept art from a short brief | `ideogram-4.6` | Plain language |
| A change to one existing picture | `ideogram-4.6-edit` | The change, then what stays the same |

## Work in this order

1. Call `inspect_comfy` with no arguments. It lists the starter workflows and the installed models.
2. Call `inspect_comfy` with `workflow` to get a complete graph. Edit that graph instead of starting from nothing.
3. Before you add a node, call `inspect_comfy` with `query` to find it and `nodes` to read its inputs. Use the names and choices it returns. A node or model it does not list is not available.
4. Call `run_comfy_workflow`. Any problems are listed by node and input. Fix those and run it again.
5. Look at the returned picture before you describe it. Change one thing at a time and keep the seed while you compare.

## Graph rules

- A graph is an object of nodes. Each has `class_type` and `inputs`. Link an input with `["nodeId", outputSlot]`.
- Put reference pictures in `images`, such as `{"source": "A2"}`, and link to them as `["source", 0]`. A value can be a variation badge, a private image URL from this chat, or `attached`.
- A badge is enlarged to 8x8 blocks on a flat fuchsia matte. Other pictures keep their size, up to 2048 pixels.
- List results in `outputs`. The server saves them, so leave out save, load and preview nodes.
- Limits: 100 nodes, 2048 pixels a side, 8 pictures in a batch, 100 steps.
- Set a new `seed` or `noise_seed` for a new picture. The same graph and seed give the same picture.

## Pixel art

Generated pixel art is only approximately on a grid. `PixelArtFixSprite` measures the grid, reduces each 8x8 block to one pixel, removes the flat background and cleans the palette.

- Return pixel art as `{"kind": "pixel_art", "node": "native", "slot": 0}`, where the node is a `PixelArtFixSprite`.
- The canvas is eight times the sprite: 544x544 for Krea 2 (68x68 cells at 8x scale, centering a 64x64 sprite with a 2-cell border margin), 512x512 for FLUX.3 64x64, 1024x1024 for 128x128. Both sides must be multiples of 16.
- For a sprite with a transparent background, use `background_source: "border"`. Name one flat background color in the prompt and put its hex in `background_hex`. The usual pairs are fuchsia `#ff00ff` and, for pink or purple subjects, highlighter green `#aaff00`.
- For a full scene, use `background_source: "none"`.
- For a 2:1 dimetric sprite, use `projection: "iso_2to1"`.
- For **Krea 2** (`krea2-pixel` / `krea2-pixel-ref`, main model): keep **8 steps**, cfg 1, `euler`, `simple`, `ConditioningZeroOut` as the negative, and `544x544` canvas; open the prompt with `Spellsource pixel art, drawn 544x544 px at 8x scale, of a 64x64-pixel sprite centered on a solid <color> background.`
- For **FLUX.3** (`flux3-pixel`, alternative): keep 16 steps, cfg 1, `euler`, `simple`, `ConditioningZeroOut`, and end the prompt with `Draw each art pixel as a square 8x8 block.` FLUX.3 copies content from a reference picture rather than style; describe style in words.

## From concept to sprite

1. Make the concept with `ideogram-4.6` or `ideogram-4`. Ask for one subject, a clear silhouette and a plain background.
2. Show it and agree on the direction if the designer asked for options.
3. Take the `krea2-pixel-ref` graph (or call `generate_card_art_variations` with `referenceUrl`). Pass the concept URL in `images.ref0`; `TextEncodeQwenImageEditPlus` encodes the reference image alongside the prompt for Krea 2 without needing a VAE latent override.
4. Ask for a new sprite of the subject in the first image. Name the few shapes and colors that must survive at 64x64.

## MOSS Image and Fibo 2

Use the requested starter with `inspect_comfy`. Edit `positive.inputs.text`, preserving the sprite scale, a flat contrasting background, and colored edges without a solid black outline. Change `sample.inputs.seed` for MOSS or `noise.inputs.noise_seed` for Fibo. Keep the supplied LoRA at strength 1, 1024×1024 dimensions and the model’s own sampling settings. Return the 64×64 sprite from `native` slot 0 as `pixel_art`.

## Krea 2 (`t2i` and `ref+t2i`)

Krea 2 Turbo with `krea2-sprites-s8-fit-global_step35761.safetensors` (`models:/krea2-sprites-s8-fit/44`) is the main Spellsource sprite generator, defaulting to **544×544** (68×68 cells at 8× scale, centering a 64×64 sprite with a 2-cell border margin) for both `t2i` and `ref+t2i`:

- **`t2i` (`krea2-pixel`)**: Use `inspect_comfy` with workflow `krea2-pixel` (or call `generate_card_art_variations` with no reference). Uses `CLIPTextEncode` (`qwen3vl_4b_bf16.safetensors`, type `krea2`) at 544×544 with 8 Euler steps, `simple` scheduler, and CFG 1.
- **`ref+t2i` (`krea2-pixel-ref`)**: Use `inspect_comfy` with workflow `krea2-pixel-ref` (or call `generate_card_art_variations` with an explicit `referenceBadge`, `referenceUrl`, or `autoGroundReference: true`). Encodes up to three reference images (`image1`, `image2`, `image3`) through `TextEncodeQwenImageEditPlus` (omitting `vae` so reference images condition via Qwen3-VL vision tokens) at 544×544 with `ConditioningZeroOut` on the negative branch.
- Keep `krea2-sprites-s8-fit-global_step35761.safetensors` at strength 1.0, use colored edges without a solid black outline, and return the native sprite from `native` slot 0 as `pixel_art`.

## Ideogram 4.6

- Write the brief in `caption.inputs.prompt`. `Ideogram46MagicPrompt` turns it into the caption the model reads, and the `text` output returns that caption.
- The magic-prompt LoRA belongs only on the text encoder that writes the caption. Encode the caption with the encoder that has no LoRA.
- `size` sets the shape through `aspect_ratio` and `megapixels`.
- To edit a picture, pass it as `images.source`. `Ideogram46Snapback` restores the pixels the edit should not have changed. Leave it out for a full restyle.

## Ideogram 4

It reads only JSON captions. Plain text gives poor results and often a gray safety image. Read `references/ideogram-4-prompting.md` for the schema, the key order and color palettes.

| Preset | `steps` | `mu` | `std` | `last_steps` |
| --- | --- | --- | --- | --- |
| Quality | 48 | 0 | 1.5 | 3 |
| Default | 20 | 0 | 1.75 | 2 |
| Turbo | 12 | 0.5 | 1.75 | 1 |

Set the same `width` and `height` on `sigmas` and `latent`.

## Reference files

- `references/ideogram-4-prompting.md`: the JSON caption schema with examples.
- `references/flux-3-prompting.md`: FLUX.3 prompting and bounding boxes.
- `references/llms.txt`: ComfyUI's own guide for agents. Its terminal commands describe a local install; here `run_comfy_workflow` runs the graph.
- `references/comfyui-workflows.md` and `references/comfyui-help.txt`: workflow options from the ComfyUI command line.
- `references/workflows/`: the pixel and concept art starter graphs.
