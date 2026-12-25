import { expect, test } from "@playwright/test";
import { TARGET_VIEWPORT_MATRIX } from "../playwright/matrix";
import { withV8Coverage } from "../playwright/coverage";

for (const profile of TARGET_VIEWPORT_MATRIX) {
  test.describe(`Responsive & modality matrix: ${profile.id}`, () => {
    test.use({
      viewport: profile.viewport,
      deviceScaleFactor: profile.deviceScaleFactor,
      hasTouch: profile.hasTouch,
      isMobile: profile.isMobile,
    });

    test(`collection page has no horizontal overflow and supports ${profile.modality} filtering`, async ({
      page,
    }, testInfo) => {
      await withV8Coverage(page, testInfo, async () => {
        await page.goto("/collection", { waitUntil: "domcontentloaded" });
        const search = page.getByRole("searchbox", { name: "Search collection cards" });
        await expect(search).toBeVisible({ timeout: 20_000 });

        // Verify no horizontal overflow at this target resolution
        const overflowPx = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(overflowPx).toBeLessThanOrEqual(2);

        // Toggle Cards -> Table view using appropriate input modality
        const tableBtn = page.getByRole("button", { name: "Table" });
        if (profile.hasTouch) {
          await tableBtn.tap();
        } else {
          await tableBtn.click();
        }
        await expect(tableBtn).toHaveAttribute("aria-pressed", "true");

        // Keyboard search submission
        await search.fill("Fire");
        await search.press("Enter");
        await expect(page).toHaveURL(/search=Fire/);
      });
    });
  });
}
