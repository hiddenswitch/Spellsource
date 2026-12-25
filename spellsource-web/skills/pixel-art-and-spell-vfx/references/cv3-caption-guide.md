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

## 3. Canonical In-Distribution Krea 2 Prompt Template (`544x544` RGB Matte)
```text
Spellsource pixel art, drawn 544x544 px at 8x scale, of a 64x64-pixel sprite centered on a solid fuchsia background. A stocky brass-armored clockwork owl perches on a glowing teal hourglass facing three-quarter view, staying well away from every edge with empty fuchsia space on all four sides. Its rounded head has solid dark vertical bar eyes framed by riveted brass brow plates, folded mechanical wing feathers with 1-pixel gaps between plates, and curved talons gripping the upper brass rim of the glowing seafoam hourglass. Warm burnished brass, pale sun-gold, seafoam-teal, and deep slate-teal form flat 3-step cel-shaded color ramps with crisp square pixel blocks, hard edges, and no anti-aliasing or gradients. A full 1px deep indigo #21215c outline follows the exterior. Upper-left light shapes flat cel-shaded planes with hard-edged color clusters and restrained interior seams.
```
