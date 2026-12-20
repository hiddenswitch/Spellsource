#!/usr/bin/env node
/**
 * Cross-language code duplication gate for Spellsource (`jscpd@4.0.5`, threshold 0%).
 *
 * Modeled on `openclaw/scripts/check-duplicates.mjs` with `assertTargetCoverage()` via
 * `git ls-files -z` so every tracked production file in each active language domain is
 * either scanned or explicitly documented in `INTENTIONAL_EXCLUSIONS`.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const VALID_SCOPES = new Set(["web", "java", "python", "unity", "all"]);

function parseScope(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--scope") {
      return argv[i + 1] ?? "";
    }
    if (arg.startsWith("--scope=")) {
      return arg.slice("--scope=".length);
    }
  }
  return "all";
}

const requestedScope = parseScope(process.argv.slice(2));
if (!VALID_SCOPES.has(requestedScope)) {
  console.error(
    `[lint-duplication] Invalid --scope "${requestedScope}". Expected one of: web, java, python, unity, all.`
  );
  process.exit(1);
}

const coverageOnly = process.argv.includes("--coverage");
const jsonReport = process.argv.includes("--json");

/**
 * Documented intentional exclusions from production duplicate scanning:
 * - Unit/E2E/live tests and Storybook stories
 * - Codegen outputs (`__generated__`, `*.scss.d.ts`, `global.d.ts`)
 * - Blockly declarative block definitions (`spellsource-web/src/blocks/*.json`)
 */
const INTENTIONAL_EXCLUSIONS = [
  {
    description: "Generated GraphQL / OpenAPI / WebGL / jOOQ / StrawberryShake clients and schemas",
    matches: (file) =>
      file.startsWith("spellsource-web/src/__generated__/") ||
      file.startsWith("spellsource-graphql/src/__generated__/") ||
      file.startsWith("spellsource-server/src/main/java/com/hiddenswitch/framework/schema/") ||
      file.startsWith("spellsource-server/src/main/java/com/hiddenswitch/framework/graphql/") ||
      file.endsWith("/GraphQL.Client.cs"),
  },
  {
    description: "Typed SCSS module declaration outputs and ambient declarations",
    matches: (file) => file.endsWith(".d.ts"),
  },
  {
    description: "Unit, integration, live, and E2E test suites",
    matches: (file) =>
      file.includes("/__tests__/") ||
      file.includes("/__mocks__/") ||
      /\.(?:test|spec|e2e\.test|live\.test)\.[a-z]+$/i.test(file) ||
      /Tests?\.cs$/i.test(file),
  },
  {
    description: "Storybook stories",
    matches: (file) => /\.stories\.[a-z]+$/i.test(file),
  },
  {
    description: "Blockly JSON block definitions",
    matches: (file) => file.startsWith("spellsource-web/src/blocks/") && file.endsWith(".json"),
  },
];

const DOMAINS = [
  {
    scope: "web",
    name: "web (TypeScript / TSX / JavaScript)",
    roots: ["spellsource-web/src", "spellsource-graphql/src"],
    extensions: new Set([".ts", ".tsx", ".js", ".mjs"]),
    formats: "typescript,tsx,javascript",
    jscpdIgnore: [
      "**/__generated__/**",
      "**/__tests__/**",
      "**/__mocks__/**",
      "**/*.d.ts",
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.test.js",
      "**/*.test.mjs",
      "**/*.spec.ts",
      "**/*.spec.tsx",
      "**/*.e2e.test.ts",
      "**/*.live.test.ts",
      "**/*.stories.ts",
      "**/*.stories.tsx",
      "**/blocks/*.json",
      "**/node_modules/**",
      "**/build/**",
      "**/.next/**",
    ],
  },
  {
    scope: "java",
    name: "java (Spellsource Framework & Authoring Sandbox)",
    roots: [
      "spellsource-server/src/main/java/com/hiddenswitch/framework",
      "spellsource-authoring-sandbox/src/main/java",
    ],
    extensions: new Set([".java"]),
    formats: "java",
    jscpdIgnore: [
      "**/com/hiddenswitch/framework/schema/**",
      "**/com/hiddenswitch/framework/graphql/**",
      "**/build/**",
      "**/out/**",
    ],
  },
  {
    scope: "python",
    name: "python (In-Sandbox Art MCP)",
    roots: ["spellsource-authoring-sandbox/python/spellsource_art_mcp"],
    extensions: new Set([".py"]),
    formats: "python",
    jscpdIgnore: ["**/__pycache__/**", "**/*.pyc", "**/test_*.py", "**/*_test.py"],
  },
  {
    scope: "unity",
    name: "unity (C# Client Runtime & Web Input)",
    submoduleSentinel: "spellsource-client/src/unity/Assets",
    submoduleGitRoot: "spellsource-client/src/unity",
    roots: [
      "spellsource-client/src/unity/Assets/Scripts",
      "spellsource-client/src/unity/Assets/SteamSocial",
      "spellsource-client/src/unity/Packages/com.hiddenswitch.web-input/Runtime",
    ],
    extensions: new Set([".cs"]),
    formats: "csharp",
    jscpdIgnore: [
      "**/GraphQL.Client.cs",
      "**/Tests/**",
      "**/*Tests.cs",
      "**/*Test.cs",
      "**/Library/**",
      "**/Temp/**",
      "**/obj/**",
      "**/bin/**",
    ],
  },
];

function normalizePath(p) {
  return p.split(path.sep).join("/");
}

function listTrackedFiles(gitCwd, prefixInRepo = "") {
  const res = spawnSync("git", ["ls-files", "-z"], {
    cwd: gitCwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(res.stderr || `git ls-files failed in ${gitCwd}`);
  }
  return res.stdout
    .split("\0")
    .filter(Boolean)
    .map((f) => normalizePath(prefixInRepo ? `${prefixInRepo}/${f}` : f));
}

function isUnderRoot(file, root) {
  return file === root || file.startsWith(`${root}/`);
}

function resolveActiveDomains() {
  const selected =
    requestedScope === "all"
      ? DOMAINS
      : DOMAINS.filter((domain) => domain.scope === requestedScope);

  const active = [];
  for (const domain of selected) {
    if (domain.submoduleSentinel) {
      const sentinelPath = path.join(repoRoot, domain.submoduleSentinel);
      if (!fs.existsSync(sentinelPath)) {
        if (requestedScope === "unity") {
          console.error(
            `[lint-duplication] Unity submodule not checked out at ${domain.submoduleSentinel}`
          );
          process.exit(1);
        }
        console.log(
          `[lint-duplication] Skipping ${domain.scope}: submodule ${domain.submoduleSentinel} is not checked out.`
        );
        continue;
      }
    }
    active.push(domain);
  }
  return active;
}

function assertTargetCoverage(domains) {
  const rootTracked = listTrackedFiles(repoRoot);
  let allCovered = true;

  for (const domain of domains) {
    let domainTracked = rootTracked;
    if (domain.submoduleGitRoot) {
      const subDir = path.join(repoRoot, domain.submoduleGitRoot);
      if (fs.existsSync(path.join(subDir, ".git"))) {
        domainTracked = listTrackedFiles(subDir, domain.submoduleGitRoot);
      }
    }

    const candidates = domainTracked.filter(
      (file) =>
        domain.roots.some((root) => isUnderRoot(file, root)) &&
        domain.extensions.has(path.extname(file))
    );

    if (candidates.length === 0) {
      console.error(
        `[lint-duplication] Domain "${domain.scope}" matched 0 tracked source files under ${domain.roots.join(", ")}`
      );
      allCovered = false;
      continue;
    }

    let scannedCount = 0;
    let excludedCount = 0;
    const unclassified = [];

    for (const file of candidates) {
      const isExcluded = INTENTIONAL_EXCLUSIONS.some((rule) => rule.matches(file));
      if (isExcluded) {
        excludedCount++;
      } else if (fs.existsSync(path.join(repoRoot, file))) {
        scannedCount++;
      } else {
        unclassified.push(file);
      }
    }

    if (unclassified.length > 0) {
      console.error(
        `[lint-duplication] Unclassified or missing tracked files in domain "${domain.scope}":`
      );
      for (const f of unclassified) {
        console.error(`  - ${f}`);
      }
      allCovered = false;
    } else {
      console.log(
        `[lint-duplication] Target coverage OK for ${domain.scope}: ${scannedCount} scanned, ${excludedCount} intentionally excluded`
      );
    }
  }

  return allCovered;
}

function resolveJscpdInvocation() {
  const localCandidates = [
    path.join(repoRoot, "node_modules", "jscpd", "bin", "jscpd"),
    path.join(repoRoot, "spellsource-web", "node_modules", "jscpd", "bin", "jscpd"),
  ];
  for (const bin of localCandidates) {
    if (fs.existsSync(bin)) {
      return { cmd: process.execPath, prefixArgs: ["--max-old-space-size=4096", bin] };
    }
  }
  return { cmd: "npx", prefixArgs: ["--yes", "jscpd@4.0.5"] };
}

const activeDomains = resolveActiveDomains();
let failed = !assertTargetCoverage(activeDomains);

if (coverageOnly) {
  process.exit(failed ? 1 : 0);
}

const { cmd, prefixArgs } = resolveJscpdInvocation();

for (const domain of activeDomains) {
  const existingRoots = domain.roots.filter((r) => fs.existsSync(path.join(repoRoot, r)));
  console.log(`\n[lint-duplication] Scanning ${domain.name}...`);
  const reportArgs = jsonReport
    ? ["--reporters", "json", "--output", path.join(".artifacts", "jscpd", domain.scope)]
    : ["--reporters", "console"];

  const res = spawnSync(
    cmd,
    [
      ...prefixArgs,
      ...existingRoots,
      "--format",
      domain.formats,
      "--noSymlinks",
      "--min-lines",
      "10",
      "--min-tokens",
      "65",
      "--threshold",
      "0",
      "--ignore",
      domain.jscpdIgnore.join(","),
      ...reportArgs,
    ],
    {
      cwd: repoRoot,
      env: process.env,
      stdio: "inherit",
    }
  );

  if (res.status !== 0) {
    failed = true;
  }
  if (res.error) {
    console.error(res.error.message);
    failed = true;
  }
}

if (failed) {
  process.exit(1);
}
console.log("\n[lint-duplication] 0 duplicate clones found across all active scopes.");
