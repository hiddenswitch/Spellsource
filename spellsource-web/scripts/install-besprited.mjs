import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

const version = "v1.26.12-spellsource.2";
const checksum = "1e765a8f9f33d40589ca7e528146c2c8624d0533aeb4dfd0006d3f3490710622";
const directory = fileURLToPath(new URL("../public/static/besprited/", import.meta.url));
const names = ["besprited.html", "besprited.js", "besprited.wasm", "besprited.data", "LICENSE.txt", "README.md"];
const hash = data => createHash("sha256").update(data).digest("hex");
async function installed() {
  try {
    const manifest = JSON.parse(await readFile(directory + "manifest.json", "utf8"));
    return manifest.archive === checksum && (await Promise.all(names.map(async name =>
      hash(await readFile(directory + name)) === manifest.files[name]))).every(Boolean);
  } catch { return false; }
}
if (!(await installed())) {
  const url = `https://github.com/hiddenswitch/Besprited/releases/download/${version}/besprited-browser-${version}.zip`;
  const response = await fetch(url, {signal: AbortSignal.timeout(120000)});
  if (!response.ok) throw new Error(`Fetching Besprited failed (${response.status})`);
  const archive = new Uint8Array(await response.arrayBuffer());
  if (hash(archive) !== checksum) throw new Error("Besprited archive checksum mismatch");
  const entries = unzipSync(archive);
  await mkdir(directory, {recursive: true});
  const files = {};
  for (const name of names) {
    const bytes = entries[name];
    files[name] = hash(bytes);
    const temp = directory + name + "." + process.pid;
    await writeFile(temp, bytes);
    await rename(temp, directory + name);
  }
  await writeFile(directory + "manifest.json", JSON.stringify({archive: checksum, files}));
}
