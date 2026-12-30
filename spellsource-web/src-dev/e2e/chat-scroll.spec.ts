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

  await page.route("**/graphql", route => route.fulfill({json: {data: {authoringConversation: {
    __typename: "AuthoringConversation", threadId: "a1", messagesJson: JSON.stringify(messages),
    activeMessageId: null, accessRole: "OWNER", canEdit: true, participants: [],
  }}}}));
  await page.route("**/api/auth/session", route => route.fulfill({json: {user: {name: "Tester"}, token: {sub: "tester"}, expires: "2099-01-01"}}));
  await page.route("**/api/authoring/**", route => {
    const url = new URL(route.request().url());
    switch (url.pathname.split("/").pop()) {
      case "projects": return route.fulfill({json: url.searchParams.get("view") === "conversations" ? {threads: [thread]} :
        {project: {id: "alpha", title: "Workshop", threads: [thread], chatThread: thread, headRevision: {cardsMap: {}}}, snapshots: []}});
      case "stream-resume": return route.fulfill({json: {threadId: "a1", messages, events: []}});
      case "uploads": return route.fulfill({body: clip, contentType: "image/webp"});
      case "chat-queue": return route.fulfill({json: {pending: [], activeId: null}});
      default: return route.fulfill({json: {items: [], after: null}});
    }
  });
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
