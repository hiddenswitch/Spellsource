import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { readAsepriteDocument, packFramesToSpriteSheetRgba } from "../../../src/lib/aseprite-codec";

test.skip(process.env.WORKSHOP_E2E_BESPRITED !== "1", "Opt-in signed browser and agent test");
test.use({ trace: "off", launchOptions: { executablePath: process.env.WORKSHOP_E2E_CHROME, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } });

function countColor(raw: Uint8Array, color: number[]) {
  let count = 0;
  for (let p = 0; p < raw.length; p += 4) if (color.every((value, channel) => raw[p + channel] === value)) count++;
  return count;
}

test("the agent edits a live Besprited cel, sees both passes, and reopens the saved layered document", async ({ page }, info) => {
  test.setTimeout(300_000);
  await page.goto("/authoring");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.locator("#username").fill(process.env.WORKSHOP_E2E_USERNAME!);
  await page.locator("#password").fill(process.env.WORKSHOP_E2E_PASSWORD!);
  await page.locator("#kc-login").click();
  await page.getByRole("textbox", { name: "Message Spellsource" }).waitFor();
  const { token } = await (await page.request.get("/api/auth/session")).json();
  const created = await page.request.post("/api/authoring/projects", { data: { operation: "create_project", title: "Besprited live review " + randomUUID().slice(0, 8) } });
  expect(created.status()).toBe(201);
  const { project } = await created.json();
  const gql = async (query: string, input: Record<string, unknown>) => {
    const response = await page.request.post("https://graphql.spellsource.com/graphql", {
      headers: { Authorization: "Bearer " + token.accessToken },
      data: { query, variables: { input } },
    });
    const value = await response.json();
    expect(value.errors).toBeUndefined();
    return value.data;
  };
  const thread = (await gql("mutation($input:CreateAuthoringChatThreadInput!){createAuthoringChatThread(input:$input){authoringChatThread{id}}}", { authoringChatThread: { projectId: project.id, createdBySub: token.sub, title: "Native cel critique", generationContextJson: { nextSeriesIndex: 0, badges: {} } } })).createAuthoringChatThread.authoringChatThread.id;
  // Use a private deterministic source so the assertions measure the operation, independent of art generation.
  const image = await sharp({ create: { width: 64, height: 64, channels: 4, background: "#302747" } })
    .png()
    .toBuffer();
  const asset = createHash("sha256").update(image).digest("hex");
  const art = { badge: "A1", sha256: asset, artUrl: "data:image/png;base64," + image.toString("base64"), prompt: "Dark purple pixel canvas" };
  await gql("mutation($input:AppendAuthoringChatMessageInput!){appendAuthoringChatMessage(input:$input){authoringChatMessage{id}}}", { threadId: thread, messageId: randomUUID(), role: "assistant", status: "COMPLETE", partsJson: [{ type: "tool-result", toolCallId: randomUUID(), toolName: "generate_card_art_variations", output: { items: [art] } }] });
  const open = async () => {
    await page.goto("/authoring/" + project.id + "?threadId=" + thread);
    await page.getByRole("button", { name: "Edit in Besprited" }).first().click();
    await page.frameLocator('iframe[title="Besprited artwork editor"]').locator("canvas").waitFor();
    await page.waitForResponse((r) => r.url().endsWith("/api/authoring/besprited") && r.request().postDataJSON()?.kind === "poll" && r.ok(), { timeout: 45_000 });
  };
  const tool = async (operation: string, opArguments: Record<string, unknown>) => {
    const response = await page.request.post("/api/mcp?projectId=" + project.id, { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "edit_aseprite_asset", arguments: { cardKey: "active", operation, opArguments: { ...opArguments, asset } } } }, timeout: 80_000 });
    const result = (await response.json()).result;
    expect(result?.isError, JSON.stringify(result?.content?.filter((c: { type: string }) => c.type === "text"))).toBe(false);
    return { data: result.structuredContent, bytes: Buffer.from(result.content.find((p: { type: string }) => p.type === "image").data, "base64") };
  };
  await open();
  const cyan = [21, 215, 180, 255],
    gold = [255, 208, 68, 255];
  const endpoint = "/api/authoring/layered-art?" + new URLSearchParams({ project: project.id, asset });
  for (const [i, color] of [cyan, gold].entries()) {
    const side = i ? 4 : 8;
    const pixels = Array.from({ length: side * side }, (_, k) => ({ x: 28 + (k % side), y: 28 + Math.floor(k / side), rgba: color }));
    const frame = await tool("besprited_paint", { pixels, frame: 0, layer: 0 });
    expect(frame.data.revision).toEqual(i + 1);
    expect(frame.data.workspacePath).toMatch(/^\/workspace\/artifacts\/.*\.png$/);
    expect(countColor(await sharp(frame.bytes).ensureAlpha().raw().toBuffer(), color)).toBeGreaterThanOrEqual(side * side);
    const visible = await page.frameLocator('iframe[title="Besprited artwork editor"]').locator("canvas").screenshot();
    expect(countColor(await sharp(visible).ensureAlpha().raw().toBuffer(), color)).toBeGreaterThanOrEqual(side * side);
    const file = await page.request.get(endpoint);
    expect(file.ok()).toBe(true);
    const native = await file.body();
    const sheet = packFramesToSpriteSheetRgba(readAsepriteDocument(native));
    expect(countColor(sheet.rgba, color)).toBe(side * side);
    if (i) expect(countColor(sheet.rgba, cyan)).toBe(48);
    await writeFile(info.outputPath("pass-" + (i + 1) + ".png"), frame.bytes);
    await writeFile(info.outputPath("visible-" + (i + 1) + ".png"), visible);
    await writeFile(info.outputPath("pass-" + (i + 1) + ".aseprite"), native);
  }
  await page.reload();
  await open();
  const reopened = await tool("besprited_capture", {});
  expect(countColor(await sharp(reopened.bytes).ensureAlpha().raw().toBuffer(), gold)).toBeGreaterThanOrEqual(16);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Use edit_aseprite_asset with operation besprited_capture, cardKey active and empty opArguments. Inspect the actual returned screenshot. What two contrasting colors are inside the mark near the middle of the dark purple drawing? Do not edit it.");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect
    .poll(
      async () => {
        const { messages } = await (await page.request.get("/api/authoring/stream-resume", { params: { threadId: thread } })).json();
        const row = messages.findLast((m: { role: string; status: string }) => m.role === "assistant" && m.status === "COMPLETE");
        const parts = row?.partsJson || [];
        if (!parts.some((part: { toolName?: string; output?: { kind?: string } }) => part.toolName === "edit_aseprite_asset" && part.output?.kind === "data-bespritedCapture")) return false;
        const answer = parts.map((p: { text?: string }) => p.text || "").join(" ");
        return /cyan|teal|turquoise|aqua|mint|green/i.test(answer) && /yellow|gold|amber|orange/i.test(answer);
      },
      { timeout: 150_000, intervals: [1000, 2000] }
    )
    .toBe(true);
  await page.screenshot({ path: info.outputPath("designer-chat.png") });
});
