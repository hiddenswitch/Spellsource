# Spellsource `-cv3` Pixel-Art Prompt & Diffusion Guide

## 1. Live ComfyUI + Krea 2 Pixel-Art Pipeline Architecture
1. **Prompt Enhancer**: Rewrites short briefs into the `-cv3` / `krea2_rgb` caption grammar (`art_lora_enhance_prompt`).
2. **Main ComfyUI Workflow (`krea2-workflow.json`)**:
   - Base UNET: `krea2_turbo_int8_convrot.safetensors`
   - Pixel-Art LoRA: `krea2-sprites-s8-fit-global_step35761.safetensors` (`models:/krea2-sprites-s8-fit/44`, step 35761)
   - Text Encoder & VAE: `qwen3vl_4b_bf16.safetensors` (`type: "krea2"`) + `qwen_image_vae.safetensors`
   - **Normal `t2i` vs explicit `ref+t2i`** (no `mode` parameter; selected automatically by whether an explicit reference image is passed):
     - `t2i` (no reference): `CLIPTextEncode` -> `ConditioningZeroOut` -> `KSampler` (`8` steps, `cfg: 1`, `euler`/`simple`, `544x544` — 68x68 cells at 8x scale, centering a 64x64 sprite with a 2-cell border margin).
     - `ref+t2i` (explicit reference): `LoadImageFromURL` (`ref0`..`ref2`) -> `TextEncodeQwenImageEditPlus` (`image1`..`image3`, no `vae`) -> `ConditioningZeroOut` -> `KSampler` (`8` steps, `cfg: 1`, `euler`/`simple`, `544x544`).
   - Sampling & Snap: `PixelArtFixSprite` (`scale: 8`, `palette: "drawn:0.02"`, `spec: "spellsource"`) -> `spellsource-art-s3` (`/art/<sha256>.png`).

## 2. Mandatory `-cv3` Prompt Rules
For generated card illustrations, sample at `544x544` (68x68 cells at 8x scale, centering a 64x64 sprite with a 2-cell border margin) before snapping. Preserve the destination grid for other sizes. Use a colored perimeter, avoiding solid black.

- **ZERO `#RRGGBB` hex codes on body, skin, clothing, magic, or props** (`689/693` Spellsource training captions use vivid natural English color ramps with zero body hexes).
- **At most ONE outline hex**: `a 1-pixel #21215c deep indigo outline around the whole silhouette and along its major seams`.
- **Top-left lighting**: Always specify flat cel lighting from the upper-left (`placing pale highlights along the upper-left planes and deep shadows along the underside and right flank`).
- **ASCII `x` only**: Write `64x64-pixel sprite, drawn 544x544 px at 8x scale` (never Unicode `×`).

## 3. Canonical In-Distribution Prompt Template
```text
This is an RGBA image with transparency. The image is a square pixel-art sprite, a 64x64-pixel sprite, drawn 544x544 px at 8x scale in three-quarter view, of a stocky brass-armored clockwork owl perched on a glowing teal hourglass, standing alone against a transparent background. The clockwork owl sits in the centre of the frame, staying well away from every edge with empty transparent space on all four sides. All four corners of the frame are empty transparent space. The sprite is drawn in crisp square pixel blocks with hard edges, a 1-pixel #21215c deep indigo outline around the whole silhouette and along its major seams, flat cel shading with 3-step colour ramps of warm burnished brass, pale sun-gold, seafoam-teal, and deep slate-teal, no anti-aliasing, gradients or soft shading, and hard binary alpha. Its rounded head has solid dark vertical bar eyes framed by riveted brass brow plates, folded mechanical wing feathers with 1-pixel transparent gaps between plates, and curved talons gripping the upper brass rim of the glowing seafoam hourglass. The lighting comes from a top-left light, flat and even, placing pale sun-gold and ice-cyan highlights along the upper-left planes and leaving deep umber and abyssal-teal shadows along the underside and right flank. The image has alpha channel and the background is transparent.
```
