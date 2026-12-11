import {randomBytes} from "node:crypto";
import {expect, test} from "@playwright/test";

test.skip(process.env.WORKSHOP_E2E_CHAT !== "1", "Creates a private QA account and asks the model three questions");
test.use({trace: "off", launchOptions: {executablePath: process.env.WORKSHOP_E2E_CHROME}});

const graphql = process.env.WORKSHOP_E2E_GRAPHQL ?? "https://graphql.spellsource.com/graphql";

test("a live response survives refreshes, stops on request and can look up image models", async ({page, request}, info) => {
  test.setTimeout(10 * 60_000);
  const username = "chatqa" + randomBytes(8).toString("hex"), password = randomBytes(22).toString("hex") + "Q!";
  const created = await (await request.post(graphql, {data: {
    query: "mutation($input:CreateAccountInput!){createAccount(input:$input){accessToken{token}}}",
    variables: {input: {username, password, email: username + "@spellsource.com", guest: false, decks: true}},
  }})).json();
  const headers = {Authorization: "Bearer " + created.data.createAccount.accessToken.token};
  const call = async (data: object) => {
    const response = await request.post("/api/authoring/projects", {headers, data});
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const {project} = await call({operation: "create_project", title: "Chat refresh QA", initialCardsMap: {}});
  const newChat = async (title: string) => {
    const {thread} = await call({operation: "create_thread", projectId: project.id, title});
    await page.goto(`/authoring/${project.id}?threadId=${thread.id}`);
    return thread.id as string;
  };
  const saved = async (threadId: string) => (await (await request.get("/api/authoring/stream-resume?threadId=" + threadId, {headers})).json());
  const composer = page.getByRole("textbox", {name: /^Message/});
  const ask = async (text: string) => {
    await composer.fill(text);
    await page.getByRole("button", {name: "Send message"}).click();
    await expect(page.getByRole("button", {name: "Stop response"})).toBeVisible();
  };
  const done = () => expect(page.getByRole("button", {name: "Stop response"})).toHaveCount(0, {timeout: 240_000});

  await page.goto("/authoring");
  await page.getByRole("button", {name: "Sign in", exact: true}).click();
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(password);
  await page.locator("#kc-login").click();
  await page.waitForURL(/\/authoring/);

  const refreshed = await newChat("Refresh");
  await ask("Without using any tools, write thirty numbered sentences about a brass owl who keeps a library. End with the line THE LIBRARY IS CLOSED.");
  await page.reload();
  await expect(page.getByRole("button", {name: "Stop response"})).toBeVisible();
  await info.attach("thinking after a refresh", {body: await page.screenshot(), contentType: "image/png"});
  const answer = page.getByRole("listitem");
  await expect(answer.nth(2)).toBeVisible({timeout: 120_000});
  await page.reload();
  await expect(answer.nth(2)).toBeVisible();
  expect((await saved(refreshed)).active).not.toBeNull();
  await done();
  await expect(page.getByText("THE LIBRARY IS CLOSED", {exact: false}).last()).toBeVisible();
  const {messages, active} = await saved(refreshed);
  expect(active).toBeNull();
  expect(messages.map((message: {role: string; status: string}) => [message.role, message.status])).toEqual([["user", "COMPLETE"], ["assistant", "COMPLETE"]]);
  await page.reload();
  await expect(answer).toHaveCount(30);

  const stopped = await newChat("Stop");
  await ask("Without using any tools, write sixty numbered sentences about a lighthouse.");
  await expect(answer.nth(2)).toBeVisible({timeout: 120_000});
  await page.getByRole("button", {name: "Stop response"}).click();
  await expect(page.getByText("Stopped", {exact: true})).toBeVisible();
  await expect.poll(async () => (await saved(stopped)).messages.at(-1).status).toBe("ABORTED");
  await page.reload();
  await expect(page.getByText("Stopped", {exact: true})).toBeVisible();
  await expect(answer.nth(2)).toBeVisible();

  const models = await newChat("Image models");
  await ask("Read the author-comfyui-workflows guide, then use inspect_comfy to list the installed image models. Do not make any pictures.");
  await done();
  const parts = (await saved(models)).messages.at(-1).partsJson;
  await info.attach("image models", {body: JSON.stringify(parts, null, 1), contentType: "application/json"});
  await info.attach("image models reply", {body: await page.screenshot({fullPage: true}), contentType: "image/png"});
  expect(JSON.stringify(parts.filter((part: {toolName?: string}) => part.toolName === "inspect_comfy"))).toContain("ideogram_4.6_int8_convrot");
});
