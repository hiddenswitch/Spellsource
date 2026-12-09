import fs from "fs/promises";
import path from "path";
import { spellsourcePages } from "../lib/seo";

const markdownDirectory = path.join(process.cwd(), "src", "pages-markdown");

async function walkMarkdownFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkMarkdownFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      results.push(fullPath);
    }
  }
  return results;
}

export async function collectSitemapPaths(): Promise<string[]> {
  const mdFiles = await walkMarkdownFiles(markdownDirectory);
  const mdRoutes = mdFiles
    .map((fileName) => {
      const rel = path.relative(markdownDirectory, fileName).replace(/\.md$/, "");
      const segments = rel.split(path.sep).map(encodeURIComponent);
      return `/${segments.join("/")}`;
    })
    .filter((route) => route !== "/privacy" && route !== "/dpa");

  const unique = new Set<string>([...Object.keys(spellsourcePages), ...mdRoutes]);
  return [...unique].sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b)));
}
