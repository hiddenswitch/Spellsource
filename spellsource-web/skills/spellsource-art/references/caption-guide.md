# Spellsource Sprite Caption Guide (`krea2-sprites-s8-vl-mix`)

Write the caption directly. Ordinary card presets use Krea 2 (`krea2-sprites-s8-vl-mix-latest.safetensors` by default in `krea2-pixel` / `krea2-pixel-ref`).

## 1. Choose a canvas and a painted size
Choose the canvas for the subject and describe the intended painted dimensions separately. The s8 LoRA uses eight generator pixels per native pixel. The canvas includes empty margin. Measure the actual silhouette after extraction. In Unity the tile width and 50 PPU determine pitch.

| In-Game Size / Role | Bucket (`width` × `height`) | Native Grid | Typical Subject Size | Examples |
| --- | --- | --- | --- | --- |
| One distinctive particle key pose | **`128x128`** | `16×16` px | 4–8 px on the longest side in an `8×8` cell | [Guided shard or glint](vfx-runtime.md#tiny-fragments-and-krea-2). Hand-place 1–3 px accents and decay cels. |
| Tiny minion, token, critter, small item/prop | **`192x192`** | `24×24` px | ~`15–20px` | Floating Eye (`15×15`), wisp, dagger, gem |
| Small / compact minion (1–3 mana characters) | **`352x352`** | `44×44` px | ~`24–40px` | Bogling (`22×23`), Cat (`21×32`), Dryad (`28×40`) |
| Standard / medium-large minion or hero *(default)* | **`544x544`** | `68×68` px | ~`44–64px` | Dreadnaught (`43×59`), heroes |
| Massive boss, dragon, giant, colossus, full scene | **`1024x1024`** | `128×128` px | ~`75–116px` | Tank Demon (`54×75`), raid bosses, towering golems, dragons |

- **Tiny particle**. Set `particleSize` in addition to the canvas. For an ice splinter try `Spellsource pixel art, drawn 128x128 px at 8x scale, of a 6x6-pixel shard of glacier ice tipped to the right. A white glint in its upper left face and a sapphire shadow on the right. Centered on a solid fuchsia background.` Pick one gesture with a lit edge. Skip character anatomy and heavy outlines.
- **Sampling**: `8` steps, `euler`, `simple`, `cfg: 1`, `ConditioningZeroOut` negative, followed by `PixelArtFixSprite` (`scale: 8`, `palette: "drawn:0.02"`, `spec: "spellsource"`).

## 2. Card sprites and reference images

With `particleSize`, the reference is a small painted guide encoded into the starting latent. Without it, use these standard card recipes.
- **Normal `t2i`**: Call `run_comfy_workflow({ preset: "krea2-pixel", prompt: "...", width, height, batchSize })`. Encodes your prompt with `CLIPTextEncode`.
- **Explicit `ref+t2i`**: Call `run_comfy_workflow({ preset: "krea2-pixel-ref", prompt: "...", images: { ref0: "<badge|url|attached>" }, width, height, batchSize })`. Encodes your prompt and reference image(s) (`image1`..`image3`, no `vae`) with `TextEncodeQwenImageEditPlus`.

## 3. Caption Grammar (from `krea2_v2` Training & Eval Distribution)
1. **Opening line**: State style, canvas size, scale, native sprite size, and flat background color using ASCII `x` only (never `×`):
   - `Spellsource pixel art, drawn 544x544 px at 8x scale, of a 64x64-pixel sprite centered on a solid fuchsia background.`
   - Use `solid fuchsia background` by default; switch to `solid highlighter green background` when the subject is pink, magenta, or purple.
2. **Silhouette & framing**: Describe facing (`facing forward`, `in three-quarter view`, `in side view`), pose, head-to-body proportions (stocky 1.5–2.75 heads tall for Spellsource characters), and open background space around limbs/edges.
3. **Details & color**: Use concrete natural-English color words (`burnished brass`, `seafoam-teal`, `cream`, `deep petrol`, `burnt sienna`)—no body `#RRGGBB` hex codes.
4. **Outline & lighting**: Close with the exterior outline and top-left cel lighting:
   - `A full 1px deep indigo #21215c outline follows the exterior. Upper-left light shapes flat cel-shaded planes with hard-edged color clusters and restrained interior seams.`

## 4. Example captions from the earlier `krea2-sprites-s8-fit` evaluations
- **544×544 Spellsource creature**:
  > `Spellsource pixel art, drawn 544x544 px at 8x scale, of a 64x64-pixel sprite centered on a solid fuchsia background. A floating turquoise sea imp faces forward. Its inverted teardrop body opens into one blackberry crescent mouth with four blunt cream snagglefangs and a coral tongue. Five gold eyes with vertical pupils sit in a pair on the brow, a pair on side stalks and a tiny spot on the cheek. One arm hooks up at left, one bends right and two curls hang below with open gaps. Mint highlights, jade midtones and deep petrol shadows. A full 1px deep indigo #21215c outline follows the exterior. Upper-left light shapes flat cel-shaded planes with hard-edged color clusters and restrained interior seams.`
- **352×352 Spellsource character**:
  > `Spellsource pixel art, drawn 352x352 px at 8x scale, of a 34x40-pixel sprite of a badger postmaster on a solid fuchsia background. Center the whole figure with the striped tail curving up at frame-left. In three-quarter view the round head sits directly on a short bell-shaped navy coat. The head takes half the height and the shoulders span two thirds of its width. Cream cheek stripes frame two pupil-less dark vertical eye bars above a glossy black nose. A peaked red cap shades the right cheek. One mitten holds the ivory envelope at frame-right by its corner, exposing a bright red wax seal. The other grasps the satchel strap. A full 1px plum outline thickens beneath the two square boots on a shared baseline. Upper-left light picks out brass buttons and the cap brim. Indigo seams divide the undithered coat panels.`
