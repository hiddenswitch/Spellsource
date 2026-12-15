import { fileURLToPath } from "node:url";
import { ensureBespritedBundle } from "@hiddenswitch/besprited-mcp/install";

const directory = fileURLToPath(new URL("../public/static/besprited/", import.meta.url));
await ensureBespritedBundle({ directory });
