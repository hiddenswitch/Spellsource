import {expect, test} from "@playwright/test";

test("the same conversation list survives switching projects, slow responses, Back and refresh", async ({page}) => {
  await page.setViewportSize({width:1300,height:850});
  const threads = [
    {id:"a1",projectId:"alpha",title:"First spark",isArchived:false},
    {id:"b1",projectId:"beta",title:"Second deck",isArchived:false},
    {id:"a2",projectId:"alpha",title:"Third study",isArchived:false},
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
  const rows = page.getByRole("navigation",{name:"Chats"}).locator("a");
  const hrefs = ["/authoring/alpha?threadId=a1","/authoring/beta?threadId=b1","/authoring/alpha?threadId=a2"];
  const stable = async () => expect.poll(()=>rows.evaluateAll(links=>links.map(a=>a.getAttribute("href")))).toEqual(hrefs);
  await stable();
  await rows.nth(0).click();
  await expect(page).toHaveURL(/threadId=a1$/);
  await rows.nth(1).click();
  await expect(page.getByText("Saved body b1")).toBeVisible();
  releaseAlpha!();
  await stable();
  await expect(page.getByText("Saved body a1")).toHaveCount(0);
  await page.goBack();
  await expect(page.getByText("Saved body a1")).toBeVisible();
  await rows.nth(2).click();
  await expect(page.getByText("Saved body a2")).toBeVisible();
  await page.reload();
  await stable();
  await expect(page.getByText("Saved body a2")).toBeVisible();
  expect(writes).toEqual([]);
  await rows.nth(1).hover();
  await page.getByRole("button",{name:"Actions for Second deck"}).click();
  await page.getByTestId("conversation-rename-btn").click();
  await page.getByLabel("Conversation title").fill("Renamed deck");
  await page.getByLabel("Conversation title").press("Enter");
  await expect(rows.nth(1)).toHaveText("Renamed deck");
  await rows.nth(1).hover();
  await page.getByRole("button",{name:"Actions for Renamed deck"}).click();
  await page.getByTestId("conversation-archive-btn").click();
  await expect(rows).toHaveCount(2);
  await page.getByTestId("conversation-toggle-archived-btn").click();
  await stable();
  await expect(rows.nth(1)).toContainText("Archived");
  await expect(page).toHaveURL(/threadId=a2$/);
  expect(writes).toEqual(["rename_thread","archive_thread"]);
  await page.goto("/authoring/alpha?buildId=staged");
  await expect(page).toHaveURL(/threadId=a1/);
  await expect(page.getByRole("link",{name:"First spark"})).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("Saved body a1")).toBeVisible();
  await expect(page.getByRole("link",{name:"Third study"})).toHaveAttribute("href","/authoring/alpha?threadId=a2&buildId=staged");
  await page.goto("/authoring/alpha?threadId=b1");
  await expect(page.getByText("This conversation is unavailable in this project.")).toBeVisible();
  await expect(page.getByText("Saved body b1")).toHaveCount(0);
});
