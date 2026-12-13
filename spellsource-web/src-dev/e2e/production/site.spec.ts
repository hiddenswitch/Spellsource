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
