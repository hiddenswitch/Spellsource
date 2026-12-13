import { expect, test } from "@playwright/test";
import website from "../../../package.json";

test.describe("site", () => {
  test("home page leads to the browser client", async ({ page }) => {
    const response = page.waitForResponse((res) =>
      new URL(res.url()).pathname === "/graphql" && res.request().postDataJSON()?.operationName === "GetBackendVersion"
    );
    await page.goto("/");
    const { data } = await (await response).json();
    expect(data.backendVersion).toMatch(/^\d+\.\d+\.\d+/);
    await expect(page.locator("footer").getByText(`Backend ${data.backendVersion}`, { exact: true })).toBeVisible();
    await expect(page.locator("footer").getByText(`Website ${website.version}`, { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Play Now" })).toHaveAttribute("href", "/game");
    await expect(page.getByRole("link", { name: "Play", exact: true }).first()).toHaveAttribute("href", "/game");
    await expect(page.getByRole("link", { name: "Get the App" })).toHaveAttribute("href", "/download");
  });

  test("download page offers the browser client first", async ({ page }) => {
    await page.goto("/download");
    await expect(page.locator("footer").getByText(`Website ${website.version}`, { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: /Play Spellsource in your browser/ })).toHaveAttribute("href", "/game");
  });
});

test("authoring keeps both release numbers and site links below the mobile composer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/authoring");
  const footer = page.locator("footer");
  await expect(footer.getByText(`Website ${website.version}`, { exact: true })).toBeVisible();
  await expect(footer.getByText(/^Backend \d+\.\d+\.\d+/)).toBeVisible();
  const composer = await page.locator("main textarea").boundingBox();
  const bar = await footer.boundingBox();
  expect(composer!.y + composer!.height).toBeLessThanOrEqual(bar!.y);
  expect(bar!.y + bar!.height).toBeLessThanOrEqual(844);
  await footer.getByRole("button", { name: "Site links" }).click();
  await expect(footer.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
});

test("wiki offers the complete Unity world map at its original resolution", async ({ page }) => {
  await page.goto("/wiki");
  const link = page.getByRole("link", { name: /Open full map/ });
  await expect(link).toHaveAttribute("href", "/static/game-ui/spellsource-world-map.png");
  const image = link.getByRole("img");
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([1218, 564]);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const bounds = await image.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    const error = await image.evaluate(img => Math.abs(img.clientWidth * 564 / 1218 - img.clientHeight));
    expect(error).toBeLessThan(1);
  }
});
