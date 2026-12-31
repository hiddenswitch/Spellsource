import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureBespritedRuntimeWebBundle } from "@hiddenswitch/besprited-mcp/install";
import {
  BESPRITED_RUNTIME_LINUX_AMD64_SHA256,
  BESPRITED_RUNTIME_REVISION,
} from "@hiddenswitch/besprited-mcp/operations";

export const DEFAULT_BESPRITED_RUNTIME_REPO = "hiddenswitch/besprited-mcp";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const wasmOutDir = path.resolve(scriptDir, "../public/static/wasm");
mkdirSync(wasmOutDir, { recursive: true });
for (const wasmFile of ["webp_enc.wasm", "webp_enc_simd.wasm"]) {
  const srcPath = require.resolve(`@jsquash/webp/codec/enc/${wasmFile}`);
  copyFileSync(srcPath, path.join(wasmOutDir, wasmFile));
}

const directory = path.resolve(scriptDir, "../public/static/besprited");
const configuredRepo =
  process.env.BESPRITED_RUNTIME_REPO?.trim() || DEFAULT_BESPRITED_RUNTIME_REPO;

const localTarballCandidates = [
  process.env.BESPRITED_RUNTIME_TARBALL?.trim(),
  path.resolve(
    scriptDir,
    "../../../worktrees-besprited/besprited-mcp/.local-runtime/tab-release/runtime-linux-amd64.tar.gz"
  ),
].filter((candidate) => Boolean(candidate && existsSync(candidate)));

await ensureBespritedRuntimeWebBundle({
  directory,
  revision: BESPRITED_RUNTIME_REVISION,
  checksum: BESPRITED_RUNTIME_LINUX_AMD64_SHA256,
  releaseRepo: configuredRepo,
  ...(localTarballCandidates[0] ? { tarballPath: localTarballCandidates[0] } : {}),
});
