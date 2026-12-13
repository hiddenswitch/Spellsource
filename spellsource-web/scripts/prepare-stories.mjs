import "./install-besprited.mjs";
import {copyFile, readFile, writeFile} from "node:fs/promises";
import {createRequire} from "node:module";

const require=createRequire(import.meta.url);
await copyFile(require.resolve("msw/mockServiceWorker.js"),new URL("../.storybook/public/mockServiceWorker.js",import.meta.url));

// A checked-in player pinned the hand stories to 4.0.23 for several releases.
// Resolve once per Storybook run so every state in an audit uses the same build.
const local = process.env.SPELLSOURCE_STORY_WEBGL_MANIFEST;
const target = new URL("../.storybook/public/story-fixtures/webgl-build.json", import.meta.url);
async function livePlayer() {
  const response = await fetch("https://spellsource.com/api/webgl/build", {signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error("Could not load the live Unity player (" + response.status + ")");
  return response.json();
}
const player = local ? JSON.parse(await readFile(local, "utf8")) : await livePlayer();
if (!player.buildId || !player.loaderUrl || !player.dataUrl || !player.frameworkUrl || !player.codeUrl)
  throw new Error("Invalid Storybook WebGL build manifest");
console.log("Storybook Unity", player.productVersion, player.buildId);
await writeFile(target, JSON.stringify(player, null, 2) + "\n");
