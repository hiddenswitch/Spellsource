import {useGuestSession} from "./client";
import { expect, test } from "@playwright/test";
import { waitForBrowserAccount } from "./client";
import { graphqlHosts } from "./hosts";

test.describe("browser client", () => {
  test("loads with visible progress and connects its subscriptions socket", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));

    const socketHosts: string[] = [];
    page.on("websocket", (ws) => {
      const url = new URL(ws.url());
      if (url.pathname === "/subscriptions") socketHosts.push(url.hostname);
    });

    // throttle so the overlay is observable; unthrottled the client is up in seconds
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 20,
      downloadThroughput: 3_000_000,
      uploadThroughput: 3_000_000,
    });

    await useGuestSession(page);
    await page.goto("/game");
    const progress = page.getByRole("progressbar");
    await expect(progress).toBeVisible();
    await expect
      .poll(async () => Number(await progress.getAttribute("aria-valuenow")), { timeout: 60_000 })
      .toBeGreaterThan(0);

    // the overlay leaves once the engine is running
    await expect(progress).toBeHidden({ timeout: 120_000 });
    await expect(page.locator("#unity-canvas")).toBeVisible();
    expect(pageErrors).toEqual([]);

    await waitForBrowserAccount(page);
    await expect.poll(() => socketHosts.length, { timeout: 60_000 }).toBeGreaterThan(0);
    for (const host of socketHosts) {
      expect(graphqlHosts, `client opened a socket to ${host}`).toContain(host);
    }
  });
});

test("a signed-out invite goes to Keycloak with its room intact before Unity boots", async ({page}) => {
  const room = "00000000-0000-4000-8000-000000000001";
  const login = page.waitForRequest(request => request.method()==="POST" &&
    new URL(request.url()).pathname==="/api/auth/signin/keycloak");
  let boots = 0;
  page.on("request", request => { if (new URL(request.url()).pathname==="/api/webgl/build") boots++; });
  await page.route("**/api/auth/session*", route => route.fulfill({json:{}}));
  await page.route("**/api/auth/signin/keycloak*", route => route.fulfill({json:{url:"/auth-test-complete"}}));
  await page.route("**/auth-test-complete", route => route.fulfill({body:"Redirected"}));
  await page.goto("/game?room="+room);
  const callback = new URLSearchParams((await login).postData()!).get("callbackUrl");
  expect(new URL(callback!).searchParams.get("room")).toBe(room);
  expect(boots).toBe(0);
});
