import { expect, test } from "@playwright/test";

test("the WebGL download, progress fill and recovery text keep the game pixel pitch", async ({ page }) => {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        user: { name: "Player" },
        token: { sub: "player", accessToken: "test" },
        expires: "2099-01-01T00:00:00Z",
      },
    })
  );
  await page.route("**/api/webgl/build**", (route) =>
    route.fulfill({
      json: { loaderUrl: "/test-loader.js", baseUrl: "/", productVersion: "4.0.62" },
    })
  );
  // Pause the download so the real /game screen can be measured before and after resizing.
  await page.route("**/test-loader.js", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.createUnityInstance = async (canvas, config, progress) => {
      progress(0.52);
      await new Promise(resolve => window.addEventListener("finish-boot", resolve, { once: true }));
      return { SendMessage() {}, async Quit() {} };
    };`,
    })
  );

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/game", { waitUntil: "domcontentloaded" });
  const bar = page.getByRole("progressbar", { name: "Downloading" });
  const caption = page.getByText("Downloading 52%", { exact: true });
  await expect(bar).toHaveAttribute("aria-valuenow", "52");
  await expect(caption).toHaveCSS("font-family", /compasspromedium/);
  await expect(caption).toHaveCSS("font-size", "48px");
  expect(await page.evaluate(async () => (await document.fonts.load("48px compasspromedium")).length)).toBe(1);
  await expect(bar.locator("div")).toHaveCSS("width", "219px"); // 73 whole pixels at 3x
  await page.setViewportSize({ width: 320, height: 180 });
  await expect(caption).toHaveCSS("font-size", "16px");
  await expect(bar.locator("div")).toHaveCSS("width", "73px");
  await expect(page.getByRole("img", { name: "Spellsource" })).toBeInViewport({ ratio: 1 });
  await expect(bar).toBeInViewport({ ratio: 1 });

  await page.evaluate(() => window.dispatchEvent(new Event("finish-boot")));
  await expect(bar).toHaveCount(0);
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("spellsource-session", {
        detail: { phase: "reconnecting" },
      })
    )
  );
  await expect(page.getByTestId("game-recovery").getByText("Reconnecting...")).toHaveCSS(
    "font-family",
    /compasspromedium/
  );
});
