import { test, expect } from "@playwright/test";

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test.describe("Workshop " + viewport.width, () => {
    test.use({ viewport, deviceScaleFactor: viewport.width === 390 ? 2 : 1 });
    test("preview, reference, original message and reversible art review", async ({ page }, info) => {
      const thread = {
        id: "a1",
        projectId: "alpha",
        projectTitle: "Workshop",
        title: "Clockwork",
        isArchived: false,
      };
      const hash = "a".repeat(64);
      const thumbnail = "/art/" + hash + ".png";
      const item = {
        title: "Clockwork Owl",
        kind: "Artwork",
        messageId: "source",
        threadId: "a1",
        projectId: "alpha",
        toolCallId: "image",
        id: "owl",
        thumbnail,
      };
      const review = {
        id: "pending",
        revision: "r1",
        expires: Date.now() + 3600000,
        proposal: "batch",
        items: [{ cardKey: "minion_owl", hash, url: thumbnail, name: "Clockwork Owl" }],
      };
      let staged = false;
      await page.route("**/graphql", (r) => r.fulfill({ json: { data: { backendVersion: "0.10.33" } } }));
      await page.route("**/api/auth/session", (r) =>
        r.fulfill({ json: { user: { name: "Tester" }, token: { sub: "tester" }, expires: "2099-01-01" } })
      );
      await page.route("**/api/authoring/projects*", (r) =>
        r.fulfill({
          json:
            new URL(r.request().url()).searchParams.get("view") === "conversations"
              ? { threads: [thread] }
              : {
                  project: {
                    id: "alpha",
                    title: "Workshop",
                    threads: [thread],
                    chatThread: thread,
                    headRevisionId: "r1",
                    headRevision: { cardsMap: {} },
                  },
                  snapshots: [],
                },
        })
      );
      await page.route("**/api/authoring/stream-resume*", (r) =>
        r.fulfill({
          json: {
            threadId: "a1",
            messages: [
              {
                id: "source",
                role: "assistant",
                status: "COMPLETE",
                partsJson: [{ type: "text", text: "Clockwork Owl" }],
              },
              {
                id: "proposal",
                role: "assistant",
                status: "COMPLETE",
                partsJson: [
                  {
                    type: "tool-result",
                    toolName: "upsert_cards",
                    toolCallId: "batch",
                    output: {
                      kind: "data-artworkConfirmation",
                      change: { operation: "assign", assignments: [{ source: "A1", cardKey: "minion_owl" }] },
                    },
                  },
                  { type: "text", text: "Use this illustration for Clockwork Owl?" },
                ],
              },
            ],
          },
        })
      );
      await page.route("**/api/authoring/chat-queue*", (r) =>
        r.fulfill({ json: { pending: [], activeId: null } })
      );
      await page.route("**/api/authoring/artifacts?*", (r) =>
        r.fulfill({ json: { items: [item], after: null } })
      );
      await page.route("**/api/authoring/artifact-preview", (r) =>
        r.fulfill({
          json: {
            url: thumbnail,
            project: "Workshop",
            revision: "r1",
            cards: [{ key: "minion_owl", name: "Clockwork Owl" }],
            assigned: [{ key: "minion_owl", name: "Clockwork Owl" }],
          },
        })
      );
      await page.route("**/api/authoring/art-review", (r) => {
        const { action } = r.request().postDataJSON();
        if (action === "stage") staged = true;
        if (action === "discard") staged = false;
        return r.fulfill({ json: { review: staged ? review : null } });
      });
      await page.route("**" + thumbnail, (r) =>
        r.fulfill({
          path: "public/static/card-images/art/Spellsource Minions/Clockwork Owl.png",
          contentType: "image/png",
        })
      );
      await page.goto("/authoring/alpha?threadId=a1");
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const open = async () => {
        if (!(await button("Artifacts").isVisible())) await button("Open sidebar").click();
        await button("Artifacts").click();
        await page.getByTitle("Preview Clockwork Owl").click();
      };
      const input = page.locator("textarea[data-workshop-composer]");
      await input.fill("Try this one");
      await open();
      const modal = page.getByRole("dialog");
      await expect(modal).toContainText("20 × 44 px");
      await expect(modal).toContainText("minion_owl");
      if (viewport.width === 390) expect(await modal.boundingBox()).toMatchObject({ x: 0, y: 0, ...viewport });
      const pitch = await modal
        .getByRole("img", { name: item.title })
        .evaluate((img) => (img.getBoundingClientRect().width * devicePixelRatio) / 20);
      expect(pitch).toBeGreaterThan(1);
      expect(pitch).toBeCloseTo(Math.round(pitch));
      await page.screenshot({ path: info.outputPath("artifact.png") });
      await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
      await page.getByTitle("Preview Clockwork Owl").click();
      await modal.getByText("Reference in chat").click();
      await expect(button("Remove Clockwork Owl")).toBeVisible();
      await expect(input).toHaveValue("Try this one");
      await page.getByText("Review artwork assignment", { exact: true }).click();
      await button("Preview in game").click();
      await page.getByText(/Unsaved preview/).click();
      await page.screenshot({ path: info.outputPath("review.png") });
      await button("Show saved").click();
      await button("Show preview").click();
      await page.reload();
      await button("Discard").click();
      await expect(button("Finalize 1")).toHaveCount(0);
      await open();
      await modal.getByLabel("Preview on card").selectOption("minion_owl");
      await modal.getByText("Preview in game").click();
      await expect(modal).toHaveCount(0);
      await button("Discard").click();
      await open();
      await modal.getByText("Open original chat").click();
      await expect(page).toHaveURL(/artifact=image&message=source/);
    });
  });
}
