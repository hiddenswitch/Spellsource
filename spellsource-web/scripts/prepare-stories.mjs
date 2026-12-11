import "./install-besprited.mjs";
import {copyFile} from "node:fs/promises";
import {createRequire} from "node:module";

const require=createRequire(import.meta.url);
await copyFile(require.resolve("msw/mockServiceWorker.js"),new URL("../.storybook/public/mockServiceWorker.js",import.meta.url));
