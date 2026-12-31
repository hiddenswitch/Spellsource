import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./src-dev/e2e",
  testMatch: [
    "sharing-multiuser.spec.ts",
    "unity-nav-automation.spec.ts",
    "chat-scroll.spec.ts",
    "chat-scroll-streaming.spec.ts",
    "streaming-steer-recovery.spec.ts",
    "realtime-workspace-sync.spec.ts",
  ],
  timeout: 120_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3205",
    browserName: "chromium",
    viewport: { width: 1360, height: 860 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "../node_modules/.bin/tsx src-dev/e2e/sharing-test-backend.mts",
      url: "http://127.0.0.1:3206/healthz",
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    },
    {
      command:
        "NEXTAUTH_SECRET=playwright-sharing-e2e-secret NEXTAUTH_URL=http://127.0.0.1:3205 KEYCLOAK_URL=http://127.0.0.1:3206 KEYCLOAK_REALM=hiddenswitch KEYCLOAK_CLIENT_ID=spellsource-web KEYCLOAK_CLIENT_SECRET=e2e-secret GRAPHQL_HOST=http://127.0.0.1:3206 NEXT_PUBLIC_GRAPHQL_HOST=http://127.0.0.1:3206 yarn dev -H 127.0.0.1 -p 3205",
      url: "http://127.0.0.1:3205/authoring",
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 120_000,
    },
  ],
});
