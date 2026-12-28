import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { resolveAuthoringSkillsOverlayDir } from "../authoring/runtime-config";

export const SPELLSOURCE_SKILL_NAMES = [
  "author-card-code",
  "custom-mechanic-and-card",
  "live-playtest-and-rebalance",
  "new-hero-class",
  "rogue-boss-and-treasures",
  "set-skeleton-and-bulk-balance",
  "spellsource-art",
] as const;

export type SpellsourceSkillName = (typeof SPELLSOURCE_SKILL_NAMES)[number];

export interface SpellsourceSkillCatalogEntry {
  name: string;
  description: string;
  skillDir: string;
  skillMarkdownPath: string;
  instructions: string;
  rawMarkdown: string;
  references: string[];
}

export function resolveSpellsourceWebRoot(): string {
  const candidates = [
    process.cwd(),
    path.resolve(process.cwd(), "spellsource-web"),
    path.resolve(__dirname, "../../.."),
    path.resolve(__dirname, "../../../.."),
  ];
  for (const candidate of candidates) {
    const skillsDir = path.join(candidate, "skills");
    if (
      fs.existsSync(skillsDir) &&
      fs.existsSync(path.join(skillsDir, "new-hero-class", "SKILL.md"))
    ) {
      return candidate;
    }
  }
  return process.cwd();
}

export function resolveSpellsourceSkillsDir(): string {
  const overlay = resolveAuthoringSkillsOverlayDir();
  if (overlay && fs.existsSync(overlay)) {
    return overlay;
  }
  return path.join(resolveSpellsourceWebRoot(), "skills");
}

function resolveBundledSkillsDir(): string {
  return path.join(resolveSpellsourceWebRoot(), "skills");
}

export function listSpellsourceSkillDirectoryPaths(): string[] {
  const bundled = resolveBundledSkillsDir();
  const overlay = resolveAuthoringSkillsOverlayDir();
  return SPELLSOURCE_SKILL_NAMES.map((name) => {
    if (overlay && fs.existsSync(path.join(overlay, name, "SKILL.md"))) {
      return path.join(overlay, name);
    }
    return path.join(bundled, name);
  });
}

export function inferSkillFileMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".groovy")) return "text/x-groovy";
  if (lower.endsWith(".java")) return "text/x-java-source";
  return "text/markdown";
}

export function listSpellsourceSkillsCatalog(): SpellsourceSkillCatalogEntry[] {
  const bundledRoot = resolveBundledSkillsDir();
  const overlayRoot = resolveAuthoringSkillsOverlayDir();
  const entries: SpellsourceSkillCatalogEntry[] = [];

  for (const skillName of SPELLSOURCE_SKILL_NAMES) {
    const overlayDir = overlayRoot ? path.join(overlayRoot, skillName) : null;
    const bundledDir = path.join(bundledRoot, skillName);
    const hasOverlaySkill = Boolean(overlayDir && fs.existsSync(path.join(overlayDir, "SKILL.md")));
    const skillDir = hasOverlaySkill ? overlayDir! : bundledDir;
    const skillMarkdownPath = path.join(skillDir, "SKILL.md");
    if (!fs.existsSync(skillMarkdownPath)) {
      continue;
    }
    const rawMarkdown = fs.readFileSync(skillMarkdownPath, "utf8");
    const parsed = matter(rawMarkdown);
    const frontmatter = (parsed.data ?? {}) as { name?: string; description?: string };
    const refSet = new Set<string>();
    for (const candidateDir of [bundledDir, overlayDir]) {
      if (!candidateDir) continue;
      const refsDir = path.join(candidateDir, "references");
      if (!fs.existsSync(refsDir)) continue;
      for (const f of fs.readdirSync(refsDir)) {
        if (fs.statSync(path.join(refsDir, f)).isFile()) refSet.add(f);
      }
    }
    const references = Array.from(refSet).sort();

    entries.push({
      name: String(frontmatter.name ?? skillName).trim(),
      description: String(frontmatter.description ?? "").trim(),
      skillDir,
      skillMarkdownPath,
      instructions: parsed.content.trim(),
      rawMarkdown,
      references,
    });
  }

  return entries;
}

export function readSpellsourceSkillFile(
  skillName: string,
  relativeSubpath = "SKILL.md"
): { content: string; mimeType: string; resolvedPath: string } | null {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skillName)) {
    return null;
  }
  const cleanSubpath = relativeSubpath.replace(/^\/+/, "") || "SKILL.md";
  const candidateRoots = [resolveAuthoringSkillsOverlayDir(), resolveBundledSkillsDir()].filter(
    (dir): dir is string => Boolean(dir)
  );
  for (const root of candidateRoots) {
    const skillsRoot = path.resolve(root);
    const skillDir = path.resolve(skillsRoot, skillName);
    if (!skillDir.startsWith(skillsRoot + path.sep)) {
      continue;
    }
    const target = path.resolve(skillDir, cleanSubpath);
    if (
      target !== path.join(skillDir, "SKILL.md") &&
      !target.startsWith(path.join(skillDir, "references") + path.sep)
    ) {
      continue;
    }
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      return {
        content: fs.readFileSync(target, "utf8"),
        mimeType: inferSkillFileMimeType(target),
        resolvedPath: target,
      };
    }
  }
  return null;
}
