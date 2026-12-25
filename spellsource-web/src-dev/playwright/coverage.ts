import fs from "node:fs";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";

const COVERAGE_DIR = path.resolve(__dirname, "../../coverage/playwright-v8");

/**
 * Wraps a Playwright page with Chromium V8 JS coverage collection when
 * COLLECT_E2E_COVERAGE=1 is set. Writes raw V8 coverage entries scoped to
 * Spellsource app bundles into coverage/playwright-v8/.
 */
export async function withV8Coverage<T>(
  page: Page,
  testInfo: TestInfo,
  fn: () => Promise<T>
): Promise<T> {
  const enabled = process.env.COLLECT_E2E_COVERAGE === "1";
  if (!enabled || !page.coverage) {
    return fn();
  }
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  try {
    return await fn();
  } finally {
    const entries = await page.coverage.stopJSCoverage();
    const filtered = entries.filter(
      (entry) =>
        entry.url.includes("/_next/static/chunks/") ||
        entry.url.includes("127.0.0.1:3000") ||
        entry.url.includes("spellsource.com")
    );
    fs.mkdirSync(COVERAGE_DIR, { recursive: true });
    const safeName = `${testInfo.file.split("/").pop() ?? "spec"}__${testInfo.title}`
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .slice(0, 140);
    const outPath = path.join(COVERAGE_DIR, `${safeName}-${testInfo.retry}.json`);
    fs.writeFileSync(outPath, JSON.stringify({ title: testInfo.title, entries: filtered }), "utf8");
  }
}
