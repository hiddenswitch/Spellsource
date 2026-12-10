import {expect, test} from "@playwright/test";

test("the same conversation list survives switching projects, slow responses, Back and refresh", async ({page}, testInfo) => {
  await page.setViewportSize({width:1300,height:850});
  const threads = [
    {id:"a1",projectId:"alpha",projectTitle:"Workshop",title:"First spark",isArchived:false},
    {id:"b1",projectId:"beta",projectTitle:"Workshop",title:"Second deck",isArchived:false},
    {id:"a2",projectId:"alpha",projectTitle:"Workshop",title:"First spark",isArchived:false},
  ];
  const writes: string[] = [];
  let releaseAlpha: () => void;
  const delayed = new Promise<void>(resolve => {releaseAlpha = resolve;});
  await page.route("**/api/auth/session", route => route.fulfill({json:{user:{name:"Tester"},token:{sub:"tester"},expires:"2099-01-01"}}));
  await page.route("**/api/authoring/projects*", async route => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      writes.push(body.operation);
      const thread = threads.find(t=>t.id===body.threadId && t.projectId===body.projectId);
      if (!thread) return route.fulfill({status:404,json:{}});
      if (body.operation==="rename_thread") thread.title=body.title;
      if (body.operation==="archive_thread") thread.isArchived=true;
      return route.fulfill({json:{thread}});
    }
    if (url.searchParams.get("view")==="conversations") return route.fulfill({json:{threads}});
    const id = url.searchParams.get("projectId");
    if (id==="alpha") await delayed;
    const inProject=threads.filter(t=>t.projectId===id && !t.isArchived);
    return route.fulfill({json:{project:{id,title:id,threads:inProject,chatThread:inProject[0],headRevision:{cardsMap:{}}},snapshots:[]}}).catch(()=>{});
  });
  await page.route("**/api/authoring/stream-resume*", route => {
    const id = new URL(route.request().url()).searchParams.get("threadId");
    return route.fulfill({json:{messages:[{id:"message-"+id,role:"assistant",partsJson:[{type:"text",text:"Saved body "+id}],status:"COMPLETE"}],events:[]}});
  });
  await page.goto("/authoring");
  const sidebar = page.getByRole("navigation",{name:"Chats"});
  const rows = sidebar.locator('a[data-testid^="conversation-tab-"]');
  const alpha = sidebar.locator('[data-project-id="alpha"]');
  const beta = sidebar.locator('[data-project-id="beta"]');
  const thread = (id: string) => page.getByTestId("conversation-tab-"+id);
  const hrefs = ["/authoring/alpha?threadId=a1","/authoring/alpha?threadId=a2","/authoring/beta?threadId=b1"];
  const stable = async () => expect.poll(()=>rows.evaluateAll(links=>links.map(a=>a.getAttribute("href")))).toEqual(hrefs);
  await stable();
  await expect(alpha.locator('a[data-testid^="conversation-tab-"]')).toHaveCount(2);
  await expect(beta.locator('a[data-testid^="conversation-tab-"]')).toHaveCount(1);
  await expect(alpha.getByRole("heading",{name:"Workshop"})).toHaveCount(1);
  await expect(beta.getByRole("heading",{name:"Workshop"})).toHaveCount(1);
  const alphaToggle = alpha.getByRole("button",{name:"Workshop",exact:true});
  const betaToggle = beta.getByRole("button",{name:"Workshop",exact:true});
  const rowAlignment = await alphaToggle.evaluate(button => {
    const center = (el: Element) => { const box = el.getBoundingClientRect(); return box.y + box.height / 2; };
    const row = button.closest("section")!;
    const title = button.lastElementChild!;
    const chat = row.querySelector("a[data-testid]")!;
    return {iconOffset: Math.abs(center(button.querySelector("svg")!) - center(title)),
      menuOffset: Math.abs(center(row.querySelector("[aria-label^='Folder actions']")!) - center(title)),
      indent: chat.getBoundingClientRect().x + parseFloat(getComputedStyle(chat).paddingLeft) - title.getBoundingClientRect().x};
  });
  expect(rowAlignment.iconOffset).toBeLessThanOrEqual(1);
  expect(rowAlignment.menuOffset).toBeLessThanOrEqual(1);
  expect(rowAlignment.indent).toBeGreaterThanOrEqual(10);
  await betaToggle.click();
  await expect(thread("b1")).toBeHidden();
  await expect(thread("a2")).toBeVisible();
  await alphaToggle.getByText("Workshop").click();
  await expect(page).toHaveURL(/\/authoring$/);
  await expect(thread("a1")).toBeHidden();
  await page.reload();
  await expect(betaToggle).toHaveAttribute("aria-expanded","false");
  await expect(alphaToggle).toHaveAttribute("aria-expanded","false");
  await betaToggle.click();
  await alphaToggle.click();
  await thread("a1").click();
  await expect(page).toHaveURL(/threadId=a1$/);
  await thread("b1").click();
  await expect(page.getByText("Saved body b1")).toBeVisible();
  await expect(page.locator("header")).toContainText("Second deck");
  const composer = page.getByRole("textbox",{name:"Message",exact:true});
  await composer.fill("Unsent draft");
  await betaToggle.getByText("Workshop").click();
  await expect(thread("b1")).toBeHidden();
  await expect(page).toHaveURL(/threadId=b1$/);
  await expect(composer).toHaveValue("Unsent draft");
  await betaToggle.click();
  await expect(page.getByText("Saved body b1")).toBeVisible();
  await testInfo.attach("Expanded project folders", {body: await page.getByLabel("Chat sidebar").screenshot(), contentType:"image/png"});
  releaseAlpha!();
  await stable();
  await expect(page.getByText("Saved body a1")).toHaveCount(0);
  await page.goBack();
  await expect(page.getByText("Saved body a1")).toBeVisible();
  await thread("a2").click();
  await expect(page.getByText("Saved body a2")).toBeVisible();
  await page.reload();
  await stable();
  await expect(page.getByText("Saved body a2")).toBeVisible();
  expect(writes).toEqual([]);
  await thread("b1").hover();
  await page.getByRole("button",{name:"Actions for Second deck"}).click();
  await page.getByTestId("conversation-rename-btn").click();
  await page.getByLabel("Conversation title").fill("Renamed deck");
  await page.getByLabel("Conversation title").press("Enter");
  await expect(thread("b1")).toHaveText("Renamed deck");
  await thread("b1").hover();
  await page.getByRole("button",{name:"Actions for Renamed deck"}).click();
  await page.getByTestId("conversation-archive-btn").click();
  await expect(rows).toHaveCount(2);
  await page.getByTestId("conversation-toggle-archived-btn").click();
  await stable();
  await expect(thread("b1")).toContainText("Archived");
  await expect(page).toHaveURL(/threadId=a2$/);
  expect(writes).toEqual(["rename_thread","archive_thread"]);
  await page.goto("/authoring/alpha?folder=1&buildId=staged");
  await expect(page).toHaveURL(/threadId=a1/);
  await expect(thread("a1")).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("Saved body a1")).toBeVisible();
  await expect(thread("a2")).toHaveAttribute("href","/authoring/alpha?threadId=a2&buildId=staged");
  await page.goto("/authoring/alpha?threadId=b1");
  await expect(page.getByText("This conversation is unavailable in this project.")).toBeVisible();
  await expect(page.getByText("Saved body b1")).toHaveCount(0);
});
