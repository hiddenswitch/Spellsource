// Run from the repository root before installing dependencies, including in shallow CI checkouts.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const manifest = "spellsource-web/package.json";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

function release(version) {
  if (typeof version !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error(`${manifest} must declare a release version (major.minor.patch), got ${version}`);
  }
  return version.split(".").map(BigInt);
}

function run(action, base = "origin/develop") {
  if (!["check", "bump"].includes(action)) {
    throw new Error("Usage: node tools/web-version.mjs check|bump [base revision]");
  }
  const revision = git("rev-parse", "--verify", "--end-of-options", `${base}^{commit}`);
  const before = JSON.parse(git("show", `${revision}:${manifest}`)).version;
  // The website used a snapshot until its first independent release.
  const previous = release(before === "0.10.0-SNAPSHOT" ? "0.10.0" : before);
  const text = readFileSync(manifest, "utf8");
  const version = JSON.parse(text).version;
  const current = release(version);
  const difference = current.map((part, i) => part - previous[i]).find(delta => delta !== 0n) ?? 0n;
  if (action === "bump") {
    const [major, minor, patch] = difference < 0n ? previous : current;
    const next = `${major}.${minor}.${patch + 1n}`;
    const updated = text.replace(/("version"\s*:\s*)"[^"]+"/, `$1"${next}"`);
    if (JSON.parse(updated).version !== next) throw new Error(`Could not update ${manifest}`);
    writeFileSync(manifest, updated);
    console.log(`Website version ${version} → ${next}`);
    return;
  }
  const changed = git("diff", "--name-only", revision, "--", "spellsource-web/") ||
    git("ls-files", "--others", "--exclude-standard", "--", "spellsource-web/");
  if (difference < 0n || (difference === 0n && changed)) {
    throw new Error(`Website version ${version} must exceed ${before} on ${base}. Run node tools/web-version.mjs bump ${base}.`);
  }
  console.log(`Website version ${version} checked against ${base} (${before})`);
}

try {
  run(...process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
