import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureBespritedBundle } from "@hiddenswitch/besprited-mcp/install";
import { BESPRITED_RELEASE_VERSION } from "@hiddenswitch/besprited-mcp/operations";

export const DEFAULT_BESPRITED_RELEASE_REPO = "hiddenswitch/forks-besprited";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const directory = path.resolve(scriptDir, "../public/static/besprited");
const configuredRepo = process.env.BESPRITED_RELEASE_REPO?.trim() || DEFAULT_BESPRITED_RELEASE_REPO;

const localCandidates = [
  process.env.BESPRITED_SOURCE_DIR?.trim(),
  path.resolve(scriptDir, `../../../worktrees-besprited/dist/besprited-browser-${BESPRITED_RELEASE_VERSION}`),
  `/home/administrator/Documents/worktrees-besprited/dist/besprited-browser-${BESPRITED_RELEASE_VERSION}`,
].filter((candidate) => Boolean(candidate && existsSync(candidate)));

await ensureBespritedBundle({
  directory,
  ...(localCandidates[0] ? { sourceDirectory: localCandidates[0] } : {}),
  fetchImpl: async (input, init) => {
    const rawUrl = String(input);
    const rewritten = rawUrl.replace(
      /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//,
      `https://github.com/${configuredRepo}/releases/download/`
    );
    const primary = await fetch(rewritten, init);
    if (primary.ok || rewritten === rawUrl) {
      return primary;
    }
    return fetch(rawUrl, init);
  },
});
