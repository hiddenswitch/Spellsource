# Concept drawings and edits in Workshop

Use these presets with `run_comfy_workflow` for a requested concept, standalone image or edit. For a game scene, stage real cards in Unity. For a playable sprite, use the [Krea caption guide](caption-guide.md). A concept can guide a sprite via `krea2-pixel-ref`.

## Create a concept

With `preset: "ideogram-4.6"` pass a single minified JSON object as the `prompt` string. The preset feeds it directly to `CLIPTextEncode`. Describe the medium, setting, action and composition in English. Keep any lettering verbatim in its own element. Set the dimensions on the tool and omit `aspect_ratio`, coordinates and `bbox` from the caption.

```json
{"high_level_description":"A bell keeper lifts a cracked brass bell over a misty harbor at dusk.","style_description":{"aesthetics":"restrained shapes and a single warm highlight","lighting":"cool upper-left light","medium":"illustration","art_style":"flat painted planes with dark indigo contours","color_palette":["#21215C","#538A91","#DBA345","#F6E2AF"]},"compositional_deconstruction":{"background":"Dark water and a low band of mist beneath a clear teal sky.","elements":[{"type":"obj","desc":"A stocky keeper in an indigo coat stands at left with one gloved arm raised."},{"type":"obj","desc":"A brass bell hangs from the raised hand. A hook-shaped crack cuts into its bright lower rim."}]}}
```

Keep this key order.

1. `high_level_description` summarizes the whole composition.
2. Optional `style_description` uses `aesthetics`, `lighting`, `medium`, `art_style` and optional `color_palette`. A photographic caption instead uses `aesthetics`, `lighting`, `photo`, `medium` (“photograph”) and optional `color_palette`.
3. `compositional_deconstruction` contains `background` for the setting, then `elements` for individual subjects. Each element uses `type`, `text` only for lettering, `desc` and optional `color_palette`. Use `obj` for a subject and `text` for lettering. Describe each subject once.

Palettes take uppercase `#RRGGBB` strings, up to 16 overall and five per element. Include the background, shadow and highlight when matching an existing design.

## Edit one image

With `preset: "ideogram-4.6-edit"` pass the original in `images.source` and use this ordered `instruction_caption` wrapper as the prompt string. State what to change and what to retain. Use only `type` then `desc` in each list entry. Describe location in words. The source sets the canvas. Omit `target_canvas` and coordinates.

```json
{"instruction_caption":{"high_level_instruction":"Replace the bell’s clapper with a pearl.","content_change_instructions":[{"type":"obj","desc":"Hang a single pearl just below the brass rim."}],"content_that_stay_the_same":[{"type":"obj","desc":"Keep the hooked crack, the keeper’s grip and the harbor."}],"style_change_instructions":[],"style_that_stay_the_same":[{"type":"lighting","desc":"Preserve the cool light and the bright lower rim."}]}}
```

## Earlier Ideogram 4 preset

Use the creation schema above with `ideogram-4`. This version also accepts an optional `bbox` immediately after `type` in each element. Coordinates are `[y_min, x_min, y_max, x_max]` on a 0–1000 grid from the upper left. Keep literal Unicode text and compact JSON. For a custom graph match the dimensions on `sigmas` and `latent`. See the [original Ideogram 4 caption specification](https://github.com/ideogram-oss/ideogram4/blob/990fe1c/docs/prompting.md#json-caption-schema) for additional examples.
