import {expect, test} from "@playwright/test";
import sharp from "sharp";

test("a slightly diagonal trackpad scroll over a Unity preview reaches older replies without layout jumps", async ({page}) => {
  await page.setViewportSize({width: 1440, height: 960});
  const thread = {id: "a1", projectId: "alpha", projectTitle: "Workshop", title: "Mint Thorn", isArchived: false};
  const messages = [1, 2, 3, 4].flatMap(i => [
    {id: "u" + i, role: "user", status: "COMPLETE", partsJson: [{type: "text", text: "Keep the thorn visible in flight. ".repeat(24)}]},
    {id: "a" + i, role: "assistant", status: "COMPLETE", partsJson: [{type: "text", text: "[Cast](/workspace/artifacts/pass" + i + "/effect-preview.webp)"}]},
  ]);
  const pixels = Buffer.alloc(256 * 384 * 3, 32);
  pixels.fill(160, pixels.length / 2);
  const clip = await sharp(pixels, {raw: {width: 256, height: 384, channels: 3, pageHeight: 192}})
    .webp({delay: [80, 80]}).toBuffer();

  const gqlThread = {
    __typename: "AuthoringThreadSummary",
    id: thread.id,
    projectId: thread.projectId,
    projectTitle: thread.projectTitle,
    createdBySub: "tester",
    title: thread.title,
    activeRevisionId: "rev-1",
    activeSessionId: null,
    badgesJson: "{}",
    isArchived: false,
    createdAt: "2026-12-31T00:00:00Z",
    updatedAt: "2026-12-31T00:00:00Z",
  };
  const gqlRevision = {
    __typename: "AuthoringRevision",
    id: "rev-1",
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
  const gqlProject = {
    __typename: "AuthoringProject",
    id: "alpha",
    ownerSub: "tester",
    title: "Workshop",
    scope: "SINGLE_CARD",
    isShared: false,
    sharedCardKey: null,
    defaultStyleSheetArtHash: null,
    defaultPaletteHexes: [],
    headRevisionId: "rev-1",
    headRevision: gqlRevision,
    revisions: [gqlRevision],
    chatThread: gqlThread,
    threads: [gqlThread],
    snapshots: [],
    createdAt: "2026-12-31T00:00:00Z",
    updatedAt: "2026-12-31T00:00:00Z",
  };

  await page.route("**/graphql", route => {
    const body = route.request().postDataJSON?.() as { operationName?: string } | undefined;
    switch (body?.operationName) {
      case "AuthoringProject":
        return route.fulfill({ json: { data: { authoringProject: gqlProject } } });
      case "AuthoringConversations":
        return route.fulfill({ json: { data: { authoringConversations: [gqlThread] } } });
      case "AuthoringFollowUps":
        return route.fulfill({
          json: { data: { authoringFollowUps: { __typename: "AuthoringFollowUpQueue", activeMessageId: null, pending: [] } } },
        });
      case "AuthoringArtReview":
        return route.fulfill({
          json: {
            data: {
              authoringArtReview: {
                __typename: "AuthoringArtReviewState",
                id: "alpha:a1",
                projectId: "alpha",
                threadId: "a1",
                revisionId: "rev-1",
                activeReviewJson: null,
                appliedProposalIds: [],
              },
            },
          },
        });
      case "AuthoringPendingChanges":
        return route.fulfill({
          json: {
            data: {
              authoringPendingChanges: {
                __typename: "AuthoringPendingChangesState",
                id: "alpha:a1",
                projectId: "alpha",
                threadId: "a1",
                revisionId: "rev-1",
                count: 0,
                items: [],
              },
            },
          },
        });
      default:
        return route.fulfill({
          json: {
            data: {
              authoringConversation: {
                __typename: "AuthoringConversationState",
                threadId: "a1",
                messagesJson: JSON.stringify(messages),
                activeMessageId: null,
                accessRole: "OWNER",
                canEdit: true,
                canManageSharing: true,
                participants: [],
              },
            },
          },
        });
    }
  });
  await page.route("**/api/auth/session", route => route.fulfill({json: {user: {name: "Tester"}, token: {sub: "tester"}, expires: "2099-01-01"}}));
  await page.route("**/api/authoring/uploads*", route => route.fulfill({body: clip, contentType: "image/webp"}));
  await page.goto("/authoring/alpha?threadId=a1");
  const chat = page.locator("[data-workshop-viewport]");
  const players = chat.getByTestId("study-presentation");
  await expect(players).toHaveCount(4);
  const surface = players.last().locator("canvas:visible, img:visible");
  await expect(surface).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => chat.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await surface.hover();
  const start = await chat.evaluate(el => ({top: el.scrollTop, height: el.scrollHeight}));
  // Horizontal containment can consume the entire gesture even when the image fits.
  await page.mouse.wheel(1, -75);
  await expect.poll(() => chat.evaluate(el => el.scrollTop)).toBeLessThan(start.top - 60);
  await page.mouse.wheel(2, -start.height);
  await expect(players.first().locator("canvas:visible, img:visible")).toBeInViewport();
  expect(await chat.evaluate(el => el.scrollHeight)).toBe(start.height);
  await expect.poll(() => chat.evaluate(el => el.scrollTop)).toBeLessThan(2);
});
