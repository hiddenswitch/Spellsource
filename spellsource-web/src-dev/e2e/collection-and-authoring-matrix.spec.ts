import { expect, test, type Locator, type Page } from "@playwright/test";
import { TARGET_VIEWPORT_MATRIX, type TargetViewportProfile } from "../playwright/matrix";
import { withV8Coverage } from "../playwright/coverage";

async function activate(locator: Locator, profile: TargetViewportProfile): Promise<void> {
  if (profile.hasTouch) {
    await locator.tap();
  } else {
    await locator.click();
  }
}

async function expectNoHorizontalOverflow(page: Page, maxDeltaPx = 2): Promise<void> {
  const overflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflowPx).toBeLessThanOrEqual(maxDeltaPx);
}

async function ensureCollectionFiltersOpen(
  page: Page,
  profile: TargetViewportProfile
): Promise<void> {
  const filtersToggle = page.getByRole("button", { name: /^Filters/ });
  if (await filtersToggle.isVisible()) {
    if ((await filtersToggle.getAttribute("aria-expanded")) !== "true") {
      await activate(filtersToggle, profile);
    }
    await expect(filtersToggle).toHaveAttribute("aria-expanded", "true");
  }
}

for (const profile of TARGET_VIEWPORT_MATRIX) {
  test.describe(`Responsive & modality matrix: ${profile.id}`, () => {
    test.use({
      viewport: profile.viewport,
      deviceScaleFactor: profile.deviceScaleFactor,
      hasTouch: profile.hasTouch,
      isMobile: profile.isMobile,
    });

    test(`collection page supports ${profile.modality} filtering, view toggle, pagination, and zero horizontal overflow`, async ({
      page,
    }, testInfo) => {
      await withV8Coverage(page, testInfo, async () => {
        await page.goto("/collection", { waitUntil: "domcontentloaded" });

        const search = page.getByRole("searchbox", { name: "Search collection cards" });
        await expect(search).toBeVisible({ timeout: 20_000 });

        const cardFaces = page.locator("#CardsList [data-card-face]");
        await expect(cardFaces.first()).toBeVisible({ timeout: 20_000 });
        await expectNoHorizontalOverflow(page);

        // Toggle Cards -> Table view using profile's primary input modality
        const tableBtn = page.getByRole("button", { name: "Table", exact: true });
        const cardsBtn = page.getByRole("button", { name: "Cards", exact: true });
        await activate(tableBtn, profile);
        await expect(tableBtn).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByRole("table", { name: "Collection cards" })).toBeVisible();
        await expectNoHorizontalOverflow(page);

        // Pagination: advance to next page and return to previous page
        const nextBtn = page.getByRole("button", { name: "Next", exact: true });
        const prevBtn = page.getByRole("button", { name: "Prev", exact: true });
        await expect(prevBtn).toBeDisabled();
        if (await nextBtn.isEnabled()) {
          await activate(nextBtn, profile);
          await expect(page).toHaveURL(/offset=25/);
          await expect(prevBtn).toBeEnabled();
          await activate(prevBtn, profile);
          await expect(prevBtn).toBeDisabled();
        }

        // Open filters drawer when collapsed on narrow viewports
        await ensureCollectionFiltersOpen(page, profile);
        await expectNoHorizontalOverflow(page);

        // Hero class filter
        const heroClassSelect = page.getByLabel("Hero Class");
        await expect(heroClassSelect).toBeVisible();
        await heroClassSelect.selectOption("ANY");
        await expect(page).toHaveURL(/heroClass=ANY/);

        // Card type filter dropdown (toggle All types and a specific card type)
        const cardTypesToggle = page.getByRole("button", { name: /Card types/ });
        await activate(cardTypesToggle, profile);
        const allTypesBtn = page.getByRole("button", { name: /^(All|Default) types$/ });
        await expect(allTypesBtn).toBeVisible();
        await activate(allTypesBtn, profile);
        await expect(page).toHaveURL(/cardType=/);
        // Close dropdown cleanly
        await activate(cardTypesToggle, profile);

        // Keyboard search submission
        await search.click();
        await search.fill("Fire");
        await search.press("Enter");
        await expect(page).toHaveURL(/search=Fire/);
        await expectNoHorizontalOverflow(page);

        // Toggle back to Cards view and verify filters persist until Reset
        await activate(cardsBtn, profile);
        await expect(cardsBtn).toHaveAttribute("aria-pressed", "true");
        await expect(page).toHaveURL(/search=Fire/);

        await ensureCollectionFiltersOpen(page, profile);
        const resetBtn = page.getByRole("button", { name: "Reset", exact: true });
        if (await resetBtn.isVisible()) {
          await activate(resetBtn, profile);
          await expect(search).toHaveValue("");
          await expect(page).not.toHaveURL(/heroClass=ANY/);
        }
        await expectNoHorizontalOverflow(page);
      });
    });

    test(`authoring page renders shell layout, navigation controls, and zero horizontal overflow (${profile.modality})`, async ({
      page,
    }, testInfo) => {
      await withV8Coverage(page, testInfo, async () => {
        await page.goto("/authoring", { waitUntil: "domcontentloaded" });

        const heading = page.getByRole("heading", { name: "What shall we make?" });
        await expect(heading).toBeVisible({ timeout: 20_000 });

        const composer = page.getByRole("textbox", { name: "Message Spellsource" });
        await expect(composer).toBeVisible();

        const sidebar = page.getByTestId("conversation-switcher-bar");
        await expect(sidebar).toBeVisible();
        await expectNoHorizontalOverflow(page);

        // Sidebar toggle navigation control
        const sidebarToggle = page.getByRole("button", { name: /^(Open|Close) sidebar$/ });
        await expect(sidebarToggle).toBeVisible();
        const initialExpanded = await sidebarToggle.getAttribute("aria-expanded");

        await activate(sidebarToggle, profile);
        const toggledExpanded = initialExpanded === "true" ? "false" : "true";
        await expect(sidebarToggle).toHaveAttribute("aria-expanded", toggledExpanded);
        await expectNoHorizontalOverflow(page);

        if (toggledExpanded === "true") {
          await expect(page.getByRole("navigation", { name: "Chats" })).toBeVisible();
          if (profile.viewport.width <= 760) {
            await expect(page.getByRole("button", { name: "Dismiss sidebar" })).toBeVisible();
          }
        }

        // Restore sidebar state using keyboard Escape on mobile drawer or toggle button
        if (toggledExpanded === "true" && profile.viewport.width <= 760) {
          await page.keyboard.press("Escape");
          await expect(sidebarToggle).toHaveAttribute("aria-expanded", "false");
        } else {
          await activate(sidebarToggle, profile);
          await expect(sidebarToggle).toHaveAttribute("aria-expanded", initialExpanded ?? "false");
        }
        await expectNoHorizontalOverflow(page);

        // Suggested prompt populates the composer, and New chat resets & focuses it
        const suggestedPrompt = "Make a two-mana spell that discovers a card.";
        const suggestionBtn = page.getByRole("button", { name: suggestedPrompt });
        await expect(suggestionBtn).toBeVisible();
        await activate(suggestionBtn, profile);
        await expect(composer).toHaveValue(suggestedPrompt);

        const newChatBtn = page.getByTestId("conversation-new-btn");
        await expect(newChatBtn).toBeVisible();
        await activate(newChatBtn, profile);
        await expect(composer).toHaveValue("");
        await expect(composer).toBeFocused();
        await expectNoHorizontalOverflow(page);
      });
    });
  });
}
