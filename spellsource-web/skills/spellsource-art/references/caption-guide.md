# Spellsource Sprite Caption Guide (`krea2-sprites-s8-fit`)

Write the prompt directly—there is no prompt-enhancement or rewriting stage. Your text goes straight to Krea 2 (`krea2-sprites-s8-fit` step `35761`, `models:/krea2-sprites-s8-fit/44`).

## 1. Trained Canvas Sizes & Sampling
- **Base model**: `krea2_turbo_int8_convrot.safetensors` + `krea2-sprites-s8-fit-global_step35761.safetensors` (strength `1.0`), `qwen3vl_4b_bf16.safetensors` (`type: "krea2"`), `qwen_image_vae.safetensors`.
- **Sampling**: `8` steps, `euler`, `simple`, `cfg: 1`, `ConditioningZeroOut` negative, followed by `PixelArtFixSprite` (`scale: 8`, `palette: "drawn:0.02"`, `spec: "spellsource"`).
- **Trained square canvas buckets (all at `8x` scale)**:
  - **`544x544`** *(default)*: `68x68` native cells, centering a `64x64` sprite with a 2-cell border margin.
  - **`192x192`**: `24x24` native cells (small props/items, ~`20x20` sprite).
  - **`352x352`**: `44x44` native cells (compact characters, ~`34x40` sprite).
  - **`1024x1024`**: `128x128` native cells (large creatures/bosses, ~`116x100` sprite).

## 2. Normal `t2i` vs Explicit `ref+t2i`
- **Normal `t2i`**: Call `generate_card_art_variations` with no reference (or `krea2-pixel` in `run_comfy_workflow`). Encodes your prompt with `CLIPTextEncode`.
- **Explicit `ref+t2i`**: Pass `referenceBadge`, `referenceUrl`, or `autoGroundReference: true` (or `krea2-pixel-ref` in `run_comfy_workflow` with `images.ref0`). Encodes your prompt and reference image(s) (`image1`..`image3`, no `vae`) with `TextEncodeQwenImageEditPlus`.

## 3. Caption Grammar (from `krea2_v2` Training & Eval Distribution)
1. **Opening line**: State style, canvas size, scale, native sprite size, and flat background color using ASCII `x` only (never `×`):
   - `Spellsource pixel art, drawn 544x544 px at 8x scale, of a 64x64-pixel sprite centered on a solid fuchsia background.`
   - Use `solid fuchsia background` by default; switch to `solid highlighter green background` when the subject is pink, magenta, or purple.
2. **Silhouette & framing**: Describe facing (`facing forward`, `in three-quarter view`, `in side view`), pose, head-to-body proportions (stocky 1.5–2.75 heads tall for Spellsource characters), and open background space around limbs/edges.
3. **Details & color**: Use concrete natural-English color words (`burnished brass`, `seafoam-teal`, `cream`, `deep petrol`, `burnt sienna`)—no body `#RRGGBB` hex codes.
4. **Outline & lighting**: Close with the exterior outline and top-left cel lighting:
   - `A full 1px deep indigo #21215c outline follows the exterior. Upper-left light shapes flat cel-shaded planes with hard-edged color clusters and restrained interior seams.`

## 4. Reference Eval Captions (`krea2-sprites-s8-fit`)
- **544×544 Spellsource creature**:
  > `Spellsource pixel art, drawn 544x544 px at 8x scale, of a 64x64-pixel sprite centered on a solid fuchsia background. A floating turquoise sea imp faces forward. Its inverted teardrop body opens into one blackberry crescent mouth with four blunt cream snagglefangs and a coral tongue. Five gold eyes with vertical pupils sit in a pair on the brow, a pair on side stalks and a tiny spot on the cheek. One arm hooks up at left, one bends right and two curls hang below with open gaps. Mint highlights, jade midtones and deep petrol shadows. A full 1px deep indigo #21215c outline follows the exterior. Upper-left light shapes flat cel-shaded planes with hard-edged color clusters and restrained interior seams.`
- **352×352 Spellsource character**:
  > `Spellsource pixel art, drawn 352x352 px at 8x scale, of a 34x40-pixel sprite of a badger postmaster on a solid fuchsia background. Center the whole figure with the striped tail curving up at frame-left. In three-quarter view the round head sits directly on a short bell-shaped navy coat. The head takes half the height and the shoulders span two thirds of its width. Cream cheek stripes frame two pupil-less dark vertical eye bars above a glossy black nose. A peaked red cap shades the right cheek. One mitten holds the ivory envelope at frame-right by its corner, exposing a bright red wax seal. The other grasps the satchel strap. A full 1px plum outline thickens beneath the two square boots on a shared baseline. Upper-left light picks out brass buttons and the cap brim. Indigo seams divide the undithered coat panels.`
