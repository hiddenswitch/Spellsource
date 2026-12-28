import fs from "node:fs";
import path from "node:path";

export const AUTHORING_AGENT_PROXY_PREFIXES = [
  "/api/authoring/chat",
  "/api/authoring/stream-resume",
  "/api/authoring/chat-queue",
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
