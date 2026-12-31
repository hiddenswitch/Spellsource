import { defineConfig } from "@playwright/test";

const useExternalStack = process.env.SPELLSOURCE_REAL_STACK_EXTERNAL === "1";
const siteUrl =
  process.env.SPELLSOURCE_SITE_URL ??
  (useExternalStack ? "https://spellsource.com" : "http://127.0.0.1:13215");

export default defineConfig({
  testDir: "./src-dev/e2e",
  testMatch: ["real-fullstack-crossbrowser-sharing.spec.ts"],
  timeout: 300_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: siteUrl,
    viewport: { width: 1360, height: 860 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  ...(useExternalStack
    ? {}
    : {
        webServer: [
          {
            command: "../node_modules/.bin/tsx src-dev/e2e/real-fullstack-sharing-harness.mts",
            url: "http://127.0.0.1:13216/healthz",
            reuseExistingServer: false,
            stdout: "pipe",
            stderr: "pipe",
            timeout: 300_000,
          },
        ],
      }),
});
