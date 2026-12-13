import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

function checkout(t, version = "0.10.9") {
  const cwd = mkdtempSync(join(tmpdir(), "web-version-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const manifest = join(cwd, "spellsource-web/package.json");
  const set = value => writeFileSync(manifest, JSON.stringify({ version: value, private: true }));
  const run = (action = "check", base = "HEAD") => {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "web-version.mjs"), action, base], {
      cwd, encoding: "utf8",
    });
    return result.status === 0 ? "pass" : result.stderr;
  };
  git("init", "-q", "-b", "develop");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  mkdirSync(join(cwd, "spellsource-web"));
  set(version);
  git("add", ".");
  git("commit", "-qm", "base");
  return { cwd, git, set, run, read: () => JSON.parse(readFileSync(manifest, "utf8")) };
}

test("only website changes require a bump, including new and staged files", t => {
  const { cwd, git, run } = checkout(t);
  writeFileSync(join(cwd, "server.txt"), "unrelated");
  git("add", ".");
  assert.equal(run(), "pass");
  writeFileSync(join(cwd, "spellsource-web/new.ts"), "new");
  assert.match(run(), /must exceed/);
  git("add", ".");
  assert.match(run(), /must exceed/);
});

test("checks the supplied base even after checkout of a merged revision", t => {
  const { cwd, git, run } = checkout(t);
  const base = git("rev-parse", "HEAD");
  git("switch", "-q", "-c", "feature");
  writeFileSync(join(cwd, "spellsource-web/new.ts"), "new");
  git("add", ".");
  git("commit", "-qm", "changed site");
  git("switch", "-q", "develop");
  git("merge", "--quiet", "--no-ff", "--no-edit", "feature");
  assert.equal(run(), "pass");
  assert.match(run("check", base), /must exceed/);
  assert.notEqual(run("check", "missing-base"), "pass");
});

test("release numbers compare numerically and the bump advances the higher patch", t => {
  const { set, run, read } = checkout(t);
  set("0.9.99");
  assert.match(run(), /must exceed/);
  assert.equal(run("bump"), "pass");
  assert.deepEqual(read(), { version: "0.10.10", private: true });
  assert.equal(run(), "pass");
  assert.equal(run("bump"), "pass");
  assert.equal(read().version, "0.10.11");
});

test("the historical snapshot can be upgraded but only stable releases can ship", t => {
  const { set, run } = checkout(t, "0.10.0-SNAPSHOT");
  for (const invalid of ["0.10.0-SNAPSHOT", "0.010.2", "0.1", null]) {
    set(invalid);
    assert.match(run(), /must declare a release version/);
  }
  set("0.10.30");
  assert.equal(run(), "pass");
});
