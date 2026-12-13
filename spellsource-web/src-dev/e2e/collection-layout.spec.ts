import { expect, test } from "@playwright/test";

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`collection fits ${viewport.width}px and keeps filters across views`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/collection");
    const mobile = viewport.width === 390;
    const cards = page.locator("#CardsList [data-card-face]");
    await expect(cards).toHaveCount(25);
    await expect.poll(() => cards.first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    const firstRow = await cards.evaluateAll(images =>
      images.filter(image => image.getBoundingClientRect().top === images[0].getBoundingClientRect().top).length
    );
    expect(firstRow).toBeGreaterThanOrEqual(mobile ? 3 : 6);
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    expect(await fits()).toBe(true);

    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Table").click();
    const table = page.getByRole("table", { name: "Collection cards" });
    await expect(table).toBeVisible();
    expect(await fits()).toBe(true);
    await button("Next").click();
    await expect(page).toHaveURL(/offset=25/);
    if (mobile) await button("Filters").click();
    await page.getByLabel("Order By").selectOption("NAME_DESC");
    await expect(page).toHaveURL(/orderBy=NAME_DESC/);
    await expect(button("Prev")).toBeDisabled();
    const name = await table.getByRole("rowheader").first().innerText();
    await page.getByLabel("Search collection cards").fill(name);
    await expect(page).toHaveURL(/search=/);
    await button("Cards").click();
    await expect.poll(() => cards.first().getAttribute("alt")).toContain(name);
    await button("Reset").click();
    await expect(page.getByLabel("Search collection cards")).toHaveValue("");
    await expect(cards).toHaveCount(25);
    if (mobile) await button("Decks").click();
    await expect(page.getByLabel("Premade Deck List").getByRole("link").first()).toBeVisible();
  });
}
