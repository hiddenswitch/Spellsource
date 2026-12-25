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

Generated pixel art is only approximately on a grid. `PixelArtFixSprite` measures the grid, reduces each 8x8 block to one pixel, removes the flat background and cleans the palette. For the canonical Spellsource sprite caption grammar, trained canvas buckets (`192x192`, `352x352`, `544x544`, `1024x1024`), and `t2i` vs `ref+t2i` rules, read `pixel-art-and-spell-vfx/references/caption-guide.md`.

- Return pixel art as `{"kind": "pixel_art", "node": "native", "slot": 0}`, where the node is a `PixelArtFixSprite`.
- For a sprite with a transparent background, use `background_source: "border"` and match `background_hex` to the flat background color named in the prompt (`#ff00ff` fuchsia, or `#aaff00` highlighter green for pink/purple subjects). Use `background_source: "none"` for full scenes and `projection: "iso_2to1"` for 2:1 dimetric sprites.
- For **Krea 2** (`krea2-pixel` / `krea2-pixel-ref`): keep `krea2-sprites-s8-fit-global_step35761.safetensors` at strength `1.0`, `544x544` default canvas, `8` Euler steps, `simple` scheduler, CFG `1`, and `ConditioningZeroOut` negative.
- For **FLUX.3** (`flux3-pixel`, alternative): keep `16` Euler steps, `simple`, CFG `1`, `ConditioningZeroOut`, and end the prompt with `Draw each art pixel as a square 8x8 block.`

## From concept to sprite

1. Make the concept with `ideogram-4.6` or `ideogram-4`. Ask for one subject, a clear silhouette and a plain background.
2. Take `krea2-pixel-ref` (or call `generate_card_art_variations` with `referenceUrl`). Pass the concept URL in `images.ref0` (`TextEncodeQwenImageEditPlus`, no `vae`).
3. Write the sprite prompt following `pixel-art-and-spell-vfx/references/caption-guide.md`, naming the key shapes and colors that must survive at `64x64`.

## MOSS Image and Fibo 2

Use the requested starter with `inspect_comfy`. Edit `positive.inputs.text`, preserving the sprite scale, a flat contrasting background, and colored edges without a solid black outline. Change `sample.inputs.seed` for MOSS or `noise.inputs.noise_seed` for Fibo. Keep the supplied LoRA at strength 1, 1024×1024 dimensions and the model’s own sampling settings. Return the 64×64 sprite from `native` slot 0 as `pixel_art`.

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
