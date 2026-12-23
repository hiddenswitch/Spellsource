# Workshop battlefield checks

Run `yarn storybook` from `spellsource-web`. Startup resolves the live client manifest once and prints its build ID. To test an unpublished player, set `SPELLSOURCE_STORY_WEBGL_MANIFEST` to the path of a local JSON manifest with the same fields as `/api/webgl/build`. The URLs must serve the Unity files to the browser with the appropriate content types, CORS and compression headers.

Use **Workshop → Players → Play Full Board** for the chat frame. Click Play to mount the match through the conversation component. Drag the lower-right grip or use the arrow keys to adjust height. Double-click or press Enter to reset. **Unity → Battlefield → Full Board With Graveyards** uses the same recorded position with a local hand slider from 0 to 10. Its untargeted spell drag is local and cannot submit a move.

With Storybook on port 6006, run the following in another terminal.

```sh
yarn audit-battlefield
node scripts/check-hand-pixels.mjs
node scripts/audit-minion-spacing.mjs
node scripts/audit-workshop-resize.mjs
```

The first command captures the board and card bounds, outward motion around each hovered card, drags, graveyards and chat height changes under `build/battlefield-audit`. For a shorter run, use `HAND_SIZES=7,10 DPR=1 yarn audit-battlefield`. Review the images alongside the measurements. Sprite rectangles are conservative and do not measure text readability.

The second command measures illustration and particle texels at every even source size from 2 through 1024. Use a fresh output directory for each build because the sweep resumes successful measurements from the chosen directory.

```sh
node scripts/check-hand-pixels.mjs build/hand-pixels-4.0.27
```

Compare the live hand and chat previews at equal physical frame widths. A 2×2 source marker at four physical pixels per texel must cover 8×8 framebuffer pixels. CSS width alone cannot establish pitch.

The spacing check captures two, three and seven minions per side with mouse and touch input. Compare the left edges of the opposing badges with the preceding actor. The responsive playtest check uses the chat portal and Artifacts sidebar at DPR 2, including a minimum-height resize, hover and reset. It measures the regular description size in CSS pixels. The larger Workshop hand uses a six-physical-pixel frame pitch at DPR 2, so a two-pixel marker spans 12 pixels.
