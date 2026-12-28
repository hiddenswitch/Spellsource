import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const AUTHORING_AGENT_PROXY_PREFIXES = [
  "/api/authoring/chat",
  "/api/authoring/chat-stream",
  "/api/authoring/stream-resume",
  "/api/authoring/chat-queue",
  "/api/authoring/bulk-recode",
  "/api/authoring/stop",
  "/api/mcp",
] as const;

/**
 * Returns the optional directory mounted from a live-updating Kubernetes ConfigMap or git-sync volume
 * containing modifiable authoring runtime config (`models.json`, `system-prompt.md`).
 */
export function resolveAuthoringConfigDir(env: Record<string, string | undefined> = process.env): string | null {
  const dir = env.AUTHORING_CONFIG_DIR?.trim();
  if (!dir) return null;
  return path.resolve(dir);
}

/**
 * Returns the optional live-updating skills overlay directory (`AUTHORING_SKILLS_DIR`), which takes
 * precedence per-file over the container's bundled `skills/` directory without restarting the pod.
 */
export function resolveAuthoringSkillsOverlayDir(env: Record<string, string | undefined> = process.env): string | null {
  const dir = env.AUTHORING_SKILLS_DIR?.trim();
  if (!dir) return null;
  return path.resolve(dir);
}

/**
 * Computes a cheap stat-based fingerprint of a directory tree (following symlinks, including
 * kubelet ConfigMap `..data` atomic swaps) so callers can hot-reload only when files change.
 */
export function computeDirectoryFingerprint(dirPath: string | null): string {
  if (!dirPath) return "";
  try {
    if (!fs.existsSync(dirPath)) return "";
  } catch {
    return "";
  }
  const entries: string[] = [];
  const walk = (current: string, relPrefix: string) => {
    let names: string[];
    try {
      names = fs.readdirSync(current).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith("..")) continue;
      const full = path.join(current, name);
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      try {
        const stat = fs.statSync(full);
        if (stat.isDirectory()) {
          walk(full, rel);
        } else if (stat.isFile()) {
          entries.push(`${rel}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
        }
      } catch {
        // Ignore transient entries during atomic ConfigMap swap.
      }
    }
  };
  walk(dirPath, "");
  return entries.join("|");
}

/**
 * Reads an optional live override file from `AUTHORING_CONFIG_DIR` (e.g. `models.json` or
 * `system-prompt.md`). Returns `null` when absent or unreadable.
 */
export function readAuthoringConfigOverride(
  fileName: string,
  env: Record<string, string | undefined> = process.env
): { content: string; mtimeMs: number; filePath: string } | null {
  const dir = resolveAuthoringConfigDir(env);
  if (!dir) return null;
  const target = path.resolve(dir, fileName);
  if (!target.startsWith(dir + path.sep)) return null;
  try {
    const stat = fs.statSync(target);
    if (!stat.isFile()) return null;
    return {
      content: fs.readFileSync(target, "utf8"),
      mtimeMs: stat.mtimeMs,
      filePath: target,
    };
  } catch {
    return null;
  }
}

/**
 * Resolves the live authoring system prompt, preferring `AUTHORING_CONFIG_DIR/system-prompt.md`
 * (ConfigMap-mountable) when present and non-empty, otherwise returning `defaultPrompt`.
 */
export function resolveAuthoringSystemPrompt(
  defaultPrompt: string,
  env: Record<string, string | undefined> = process.env
): string {
  const override = readAuthoringConfigOverride("system-prompt.md", env);
  const trimmed = override?.content.trim();
  return trimmed ? trimmed : defaultPrompt;
}

/**
 * Decodes a Kubernetes ConfigMap key using `__` as a path separator (e.g.
 * `spellsource-art__references__ideogram-4-prompting.md` -> `spellsource-art/references/ideogram-4-prompting.md`)
 * or validates a normal nested relative path. Rejects traversal (`..`) or absolute paths.
 */
export function decodeConfigMapSkillRelativePath(rawRelPath: string): string | null {
  const normalized = rawRelPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return null;
  const decoded = normalized.includes("/") ? normalized : normalized.replace(/__/g, "/");
  const segments = decoded.split("/");
  if (segments.some((s) => !s || s === "." || s === ".." || s.startsWith(".."))) {
    return null;
  }
  return segments.join("/");
}

let cachedMergedSkills: { key: string; baseDir: string } | null = null;

function copyTree(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.startsWith("..")) continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
      copyTree(src, dst);
    } else if (stat.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

function overlaySkillTree(overlayRoot: string, dstSkillsDir: string): void {
  const walk = (current: string, relPrefix: string) => {
    for (const name of fs.readdirSync(current)) {
      if (name.startsWith("..")) continue;
      const full = path.join(current, name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      if (stat.isDirectory()) {
        walk(full, rel);
      } else if (stat.isFile()) {
        const decoded = decodeConfigMapSkillRelativePath(rel);
        if (!decoded) continue;
        const target = path.resolve(dstSkillsDir, decoded);
        if (!target.startsWith(dstSkillsDir + path.sep)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(full, target);
      }
    }
  };
  walk(overlayRoot, "");
}

/**
 * Materializes a merged `<baseDir>/skills/` tree combining bundled skills with a live ConfigMap
 * or directory overlay (`AUTHORING_SKILLS_DIR`). Supports both nested paths and flat Kubernetes
 * ConfigMap keys (`spellsource-art__SKILL.md`, `spellsource-art__references__foo.md`), so patching
 * a ConfigMap hot-reloads any skill, reference, or ComfyUI workflow JSON with zero pod restart.
 */
export function materializeMergedSkillsBaseDir(
  bundledBaseRoot: string,
  overlayDir: string | null
): string {
  const fp = computeDirectoryFingerprint(overlayDir);
  if (!overlayDir || !fp) {
    return bundledBaseRoot;
  }
  const cacheKey = `${bundledBaseRoot}\0${overlayDir}\0${fp}`;
  if (cachedMergedSkills && cachedMergedSkills.key === cacheKey && fs.existsSync(cachedMergedSkills.baseDir)) {
    return cachedMergedSkills.baseDir;
  }

  const hash = crypto.createHash("sha256").update(cacheKey).digest("hex").slice(0, 16);
  const stagingRoot = path.join(os.tmpdir(), "spellsource-effective-skills");
  const baseDir = path.join(stagingRoot, hash);
  const dstSkillsDir = path.join(baseDir, "skills");

  if (!fs.existsSync(dstSkillsDir)) {
    const tmpDir = path.join(stagingRoot, `${hash}.tmp-${process.pid}-${Date.now()}`);
    const tmpSkills = path.join(tmpDir, "skills");
    fs.mkdirSync(tmpSkills, { recursive: true });
    const bundledSkills = path.join(bundledBaseRoot, "skills");
    if (fs.existsSync(bundledSkills)) {
      copyTree(bundledSkills, tmpSkills);
    }
    overlaySkillTree(overlayDir, tmpSkills);
    try {
      fs.renameSync(tmpDir, baseDir);
    } catch {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    // Keep at most 4 recent generations in tmpdir
    try {
      const dirs = fs
        .readdirSync(stagingRoot)
        .filter((d) => !d.includes(".tmp-"))
        .map((d) => ({ name: d, mtime: fs.statSync(path.join(stagingRoot, d)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      for (const stale of dirs.slice(4)) {
        fs.rmSync(path.join(stagingRoot, stale.name), { recursive: true, force: true });
      }
    } catch {
      // Best-effort cleanup
    }
  }

  cachedMergedSkills = { key: cacheKey, baseDir };
  return baseDir;
}

/**
 * When `AUTHORING_AGENT_UPSTREAM_URL` is configured on the WebUI deployment, routes long-running
 * Mastra agent & MCP endpoints to the decoupled agent service so WebUI deploys never interrupt chats.
 */
export function resolveAuthoringAgentProxyTarget(
  requestUrl: string | undefined,
  env: Record<string, string | undefined> = process.env
): string | null {
  const upstream = env.AUTHORING_AGENT_UPSTREAM_URL?.trim();
  if (!upstream || !requestUrl) return null;
  const pathname = requestUrl.split("?")[0] || "";
  const matches = AUTHORING_AGENT_PROXY_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix + "/")
  );
  if (!matches) return null;
  return upstream.replace(/\/+$/, "") + requestUrl;
}
