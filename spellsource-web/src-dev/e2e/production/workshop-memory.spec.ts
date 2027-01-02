import { expect } from "@playwright/test";
import { test, useGuestSession } from "./client";

// 3072 WebAssembly pages allow boot to start but force a real heap growth failure.
test.use({
  launchOptions: {
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--js-flags=--wasm-max-mem-pages=3072"],
  },
});

test("a failed Unity allocation reports the original error once without a native dialog", async ({ page }, info) => {
  await useGuestSession(page);
  let dialogs = 0;
  page.on("dialog", async dialog => {
    dialogs++;
    await dialog.dismiss();
  });
  const reports: { message: string; source: string; heapBytes: number }[] = [];
  // Avoid sending deliberately induced failures to production telemetry.
  await page.route("**/graphql", async route => {
    const request = route.request();
    const body = request.method() === "POST" && request.postDataJSON();
    if (body?.operationName !== "ReportAuthoringClientError") return route.fallback();
    reports.push(body.variables.input);
    await route.fulfill({ json: { data: { reportAuthoringClientError: true } } });
  });
  const build = process.env.SPELLSOURCE_EXPECTED_BUILD_ID;
  await page.goto(build ? "/game?buildId=" + encodeURIComponent(build) : "/game");
  const alert = page.getByRole("alert").filter({ hasText: "ran out of memory" });
  await expect(alert).toBeVisible({ timeout: 60000 });
  await expect(alert).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(page.getByRole("button", {name: "Reload and restore session"})).toBeVisible();
  await page.screenshot({ path: info.outputPath("heap-limit.png") });
  expect(dialogs).toBe(0);
  await expect.poll(() => reports.length).toBe(1);
  expect(reports[0].source).toBe("unity.boot");
  expect(reports[0].message).toMatch(/OOM|out of memory/i);
  expect(reports[0].heapBytes).toBeGreaterThan(0);
  expect(reports[0].heapBytes).toBeLessThanOrEqual(192 * 1024 * 1024);
});
