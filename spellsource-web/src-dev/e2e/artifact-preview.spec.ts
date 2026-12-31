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
      const gqlThread = {
        __typename: "AuthoringThreadSummary",
        id: "a1",
        projectId: "alpha",
        projectTitle: "Workshop",
        createdBySub: "tester",
        title: "Clockwork",
        activeRevisionId: "r1",
        activeSessionId: null,
        badgesJson: "{}",
        isArchived: false,
        createdAt: "2026-12-31T00:00:00Z",
        updatedAt: "2026-12-31T00:00:00Z",
      };
      const gqlRev = {
        __typename: "AuthoringRevision",
        id: "r1",
        projectId: "alpha",
        revisionNumber: 1,
        parentRevisionId: null,
        source: "USER_EDIT",
        summary: "Initial",
        cardsMapJson: "{}",
        testsMapJson: "{}",
        encounterSpecJson: null,
        createdAt: "2026-12-31T00:00:00Z",
      };
      const gqlProj = {
        __typename: "AuthoringProject",
        id: "alpha",
        ownerSub: "tester",
        title: "Workshop",
        scope: "SINGLE_CARD",
        isShared: false,
        sharedCardKey: null,
        defaultStyleSheetArtHash: null,
        defaultPaletteHexes: [],
        headRevisionId: "r1",
        headRevision: gqlRev,
        revisions: [gqlRev],
        chatThread: gqlThread,
        threads: [gqlThread],
        snapshots: [],
        createdAt: "2026-12-31T00:00:00Z",
        updatedAt: "2026-12-31T00:00:00Z",
      };
      const messages = [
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
      ];
      const buildArtReviewState = () => ({
        __typename: "AuthoringArtReviewState",
        id: "alpha:a1",
        projectId: "alpha",
        threadId: "a1",
        revisionId: "r1",
        activeReviewJson: staged ? JSON.stringify(review) : null,
        appliedProposalIds: [],
      });

      await page.route("**/graphql", (r) => {
        const body = r.request().postDataJSON?.() as {
          operationName?: string;
          variables?: { input?: { action?: string } };
        } | undefined;
        switch (body?.operationName) {
          case "AuthoringProject":
            return r.fulfill({ json: { data: { authoringProject: gqlProj } } });
          case "AuthoringConversations":
            return r.fulfill({ json: { data: { authoringConversations: [gqlThread] } } });
          case "AuthoringConversation":
            return r.fulfill({
              json: {
                data: {
                  authoringConversation: {
                    __typename: "AuthoringConversationState",
                    threadId: "a1",
                    activeMessageId: null,
                    messagesJson: JSON.stringify(messages),
                    accessRole: "OWNER",
                    canEdit: true,
                    canManageSharing: true,
                    participants: [],
                  },
                },
              },
            });
          case "AuthoringFollowUps":
            return r.fulfill({
              json: {
                data: {
                  authoringFollowUps: {
                    __typename: "AuthoringFollowUpQueue",
                    activeMessageId: null,
                    pending: [],
                  },
                },
              },
            });
          case "AuthoringArtifacts":
            return r.fulfill({
              json: {
                data: {
                  authoringArtifacts: {
                    __typename: "AuthoringArtifactPage",
                    items: [{ __typename: "AuthoringArtifactItem", ...item, cardKey: null, filePath: null }],
                    after: null,
                  },
                },
              },
            });
          case "AuthoringArtifactPreview":
            return r.fulfill({
              json: {
                data: {
                  authoringArtifactPreview: {
                    __typename: "AuthoringArtifactPreviewPayload",
                    json: JSON.stringify({
                      url: thumbnail,
                      project: "Workshop",
                      revision: "r1",
                      cards: [{ key: "minion_owl", name: "Clockwork Owl" }],
                      assigned: [{ key: "minion_owl", name: "Clockwork Owl" }],
                    }),
                  },
                },
              },
            });
          case "AuthoringArtReview":
            return r.fulfill({ json: { data: { authoringArtReview: buildArtReviewState() } } });
          case "MutateAuthoringArtReview": {
            const action = body.variables?.input?.action;
            if (action === "stage") staged = true;
            if (action === "discard") staged = false;
            return r.fulfill({
              json: {
                data: {
                  mutateAuthoringArtReview: {
                    __typename: "AuthoringArtReviewMutationResult",
                    state: buildArtReviewState(),
                    revision: null,
                    project: null,
                  },
                },
              },
            });
          }
          case "AuthoringPendingChanges":
            return r.fulfill({
              json: {
                data: {
                  authoringPendingChanges: {
                    __typename: "AuthoringPendingChangesState",
                    id: "alpha:a1",
                    projectId: "alpha",
                    threadId: "a1",
                    revisionId: "r1",
                    count: 0,
                    items: [],
                  },
                },
              },
            });
          default:
            return r.fulfill({ json: { data: { backendVersion: "0.10.33" } } });
        }
      });
      await page.route("**/api/auth/session", (r) =>
        r.fulfill({ json: { user: { name: "Tester" }, token: { sub: "tester" }, expires: "2099-01-01" } })
      );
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
