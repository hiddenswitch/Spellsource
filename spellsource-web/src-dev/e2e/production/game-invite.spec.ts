import { expect } from "@playwright/test";
import { queryUnityGameState, queryUnityUiTargets, test, useGuestSession, waitForBrowserAccount } from "./client";

for (const dpr of [1, 2]) {
  test.describe(`constructed invitation at DPR ${dpr}`, () => {
    test.use({ deviceScaleFactor: dpr });

    test("a second browser opens a live room and can scroll through decks", async ({ page, browser }, info) => {
      test.setTimeout(240_000);
      await page.setViewportSize(dpr === 1 ? { width: 1878, height: 929 } : { width: 1574, height: 1112 });
      const sender = await browser.newContext();
      try {
        const seat = await useGuestSession(await sender.newPage());
        const graph = async (query: string, variables = {}) => {
          const response = await sender.request.post(seat.origin + "/graphql", {
            data: { query, variables },
            headers: { Authorization: "Bearer " + seat.token },
          });
          const body = await response.json();
          expect(body.errors).toBeUndefined();
          return body.data;
        };
        const { decks } = await graph("{ decks { collection { id validationReport { valid } } } }");
        const deckId = decks.find((deck: { collection: { validationReport?: { valid: boolean } } }) =>
          deck.collection.validationReport?.valid !== false)?.collection.id;
        expect(deckId).toBeTruthy();
        // Open challenge, visible only via its URL. The test never contacts another user.
        const { sendInvite } = await graph(
          "mutation Send($input: InvitePostInput!) { sendInvite(input: $input) { invite { id expiresAt } } }",
          { input: { deckId, friend: false } }
        );
        const { id, expiresAt } = sendInvite.invite;
        try {
          expect(Number(expiresAt) - Date.now()).toBeGreaterThan(59 * 60_000);
          await useGuestSession(page);
          const params = new URLSearchParams({ room: id });
          if (process.env.SPELLSOURCE_EXPECTED_BUILD_ID) params.set("buildId", process.env.SPELLSOURCE_EXPECTED_BUILD_ID);
          await page.goto("/game?" + params);
          await waitForBrowserAccount(page);
          const deckPicker = 5;
          await expect.poll(async () => (await queryUnityGameState(page))?.currentRoute, { timeout: 30_000 }).toBe(deckPicker);
          await expect.poll(async () => (await queryUnityUiTargets(page)).filter(t => t.label.includes("\n")).length).toBeGreaterThan(1);
          const { invite } = await graph("query Read($id: String!) { invite(inviteId: $id) { invite { expiresAt } } }", { id });
          expect(Number(invite.invite.expiresAt)).toBeGreaterThan(Number(expiresAt));
          await page.screenshot({ path: info.outputPath(`decks-${dpr}.png`) });
          await page.mouse.move(780, 500);
          // Cross the old 90-second timeout on the full audit.
          for (let i = 0; i < (process.env.SPELLSOURCE_LONG_INVITE_TEST ? 50 : 3); i++) {
            await page.mouse.wheel(0, i % 10 < 5 ? 350 : -350);
            await page.waitForTimeout(2000);
            expect((await queryUnityGameState(page))?.currentRoute).toBe(deckPicker);
            await expect(page.getByTestId("game-recovery")).toHaveCount(0);
          }
        } finally {
          await graph("mutation Delete($id: String!) { deleteInvite(inviteId: $id) { invite { id } } }", { id });
        }
      } finally {
        await sender.close();
      }
    });
  });
}

test("a Collection edit leaves only the saved copy after filtering starters and submits its ID", async ({page, browser, baseURL}, info) => {
  test.skip(process.env.SPELLSOURCE_INVITE_ROUNDTRIP !== "1", "Full two-browser constructed match");
  test.setTimeout(240_000);
  await page.setViewportSize({width:1878, height:929});
  const sender = await browser.newContext({baseURL});
  try {
    const host = await sender.newPage();
    const seat = await useGuestSession(host);
    const graph = async (query:string, variables = {}) => {
      const response = await sender.request.post(seat.origin + "/graphql", {
        data:{query,variables}, headers:{Authorization:"Bearer " + seat.token}
      });
      const body = await response.json();
      expect(body.errors).toBeUndefined();
      return body.data;
    };
    const {decks} = await graph("{decks{collection{id isStandardDeck validationReport{valid}}}}");
    const starter = decks.find(({collection:c}: {collection:{isStandardDeck:boolean;validationReport?:{valid:boolean}}}) => c.isStandardDeck && c.validationReport?.valid).collection.id;
    await useGuestSession(page);
    await page.goto("/collection?deckId=" + starter);
    await page.getByRole("button",{name:"Duplicate",exact:true}).click({timeout:30_000});
    const name = page.getByLabel("Deck name");
    await expect(name).toHaveValue(/Copy/,{timeout:15_000});
    const chosen = new URL(page.url()).searchParams.get("deckId");
    expect(chosen).toBeTruthy();
    expect(chosen).not.toBe(starter);
    const label = "Visitor Broadway";
    await name.fill(label);
    await page.getByRole("button",{name:"Save",exact:true}).click();
    await expect(page.getByText("Deck saved.")).toBeVisible({timeout:15_000});
    const {sendInvite:{invite:{id}}} = await graph(
      "mutation Send($input: InvitePostInput!){sendInvite(input:$input){invite{id}}}", {input:{deckId:starter,friend:false}});
    try {
      const params = new URLSearchParams();
      if (process.env.SPELLSOURCE_EXPECTED_BUILD_ID) params.set("buildId", process.env.SPELLSOURCE_EXPECTED_BUILD_ID);
      await page.goto("/game?room=" + id + "&" + params);
      await waitForBrowserAccount(page);
      const click = async (match:(t:import("./client").UnityUiTargetSpec)=>boolean) => {
        await expect.poll(async () => (await queryUnityUiTargets(page)).some(match), {timeout:30_000}).toBe(true);
        const target = (await queryUnityUiTargets(page)).find(match)!;
        const bounds = (await page.locator("canvas").boundingBox())!;
        await page.mouse.click(bounds.x + bounds.width * target.fx, bounds.y + bounds.height * target.fy);
      };
      await expect.poll(async () => (await queryUnityUiTargets(page)).filter(t=>t.label.includes("\n")).length).toBeGreaterThan(1);
      await click(t=>t.label.trim()==="Starter Decks");
      await expect.poll(async () => (await queryUnityUiTargets(page)).filter(t=>t.label.includes("\n"))
        .map(t=>t.label.split("\n").pop()), {timeout:10_000}).toEqual([label]);
      await page.screenshot({path:info.outputPath("owned.png")});
      await click(t=>t.label.includes(label));
      const accepted = page.waitForRequest(req=>req.url().endsWith("/graphql") && req.method()==="POST"
        && req.postDataJSON()?.query?.includes("acceptInvite("));
      await click(t=>/^play$/i.test(t.label.trim()) || /^choose$/i.test(t.name));
      expect((await accepted).postDataJSON().variables.input.deckId).toBe(chosen);
      await expect.poll(async () => Boolean((await graph("{isInMatch}")).isInMatch),{timeout:35_000}).toBe(true);
      await host.goto("/game?" + params);
      await waitForBrowserAccount(host);
      for (const player of [page,host]) {
        await expect.poll(async () => (await queryUnityGameState(player))?.totalEntityCount,{timeout:50_000}).toBeGreaterThan(0);
      }
    } finally {
      await graph("mutation {concedeGame}").catch(()=>null);
      await graph("mutation Delete($id:String!){deleteInvite(inviteId:$id){invite{id}}}", {id}).catch(()=>null);
    }
  } finally { await sender.close(); }
});
