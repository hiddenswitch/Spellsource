import {expect} from "@playwright/test";
import {test, useGuestSession} from "./client";

test("Collection edits the signed-in player's game decks", async ({page, baseURL}, info) => {
  const seat = await useGuestSession(page);
  if (baseURL?.startsWith("http://localhost")) {
    await page.route("http://localhost:*/graphql", async route => {
      const response = await page.request.post(seat.origin+"/graphql", {data: route.request().postDataJSON(),
        headers: {Authorization: "Bearer " + seat.token}});
      await route.fulfill({response});
    });
  }
  const read = async () => {
    const response = await page.request.post(seat.origin + "/graphql", {data:{query:"{ decks { collection { id name heroClass inventory { cardId count } } } }"},
      headers:{Authorization:"Bearer "+seat.token}});
    const result = await response.json();
    expect(result.errors).toBeUndefined();
    type Snapshot = {id:string; name:string; inventory:{cardId:string;count:number}[]};
    return (result.data.decks as {collection:Snapshot}[]).map(row => row.collection);
  };
  const button = (name:string) => page.getByRole("button",{name,exact:true});
  await page.goto("/collection");
  await expect(button("Create")).toBeVisible({timeout:30000});
  await button("Create").click();
  await page.locator(".dropdown-item").first().click({timeout:30000});
  const name = page.getByLabel("Deck name");
  await expect(name).toBeVisible({timeout:15000});
  await name.fill("Collection round trip");
  const add = page.getByRole("button",{name:/^Add .* to deck$/}).first();
  await add.click();
  await add.click();
  await button("Save").click();
  await expect(page.getByText("Deck saved.")).toBeVisible({timeout:15000});
  const id = new URL(page.url()).searchParams.get("deckId");
  const saved = (await read()).find(d=>d.id===id);
  expect(saved?.name).toBe("Collection round trip");
  expect(saved?.inventory).toHaveLength(2);
  expect(saved?.inventory[0].cardId).toEqual(saved?.inventory[1].cardId);
  await page.reload();
  await expect(page.getByText("2/30",{exact:true})).toBeVisible({timeout:15000});
  await expect(page.locator('button[title^="Remove one"]').first()).toBeVisible();
  await page.screenshot({path:info.outputPath("edit-deck.png")});
  await page.locator('button[title^="Remove one"]').first().click();
  await button("Save").click();
  await expect(page.getByText("Deck saved.")).toBeVisible({timeout:15000});
  expect((await read()).find(d=>d.id===id)?.inventory).toHaveLength(1);
  await button("Delete").click();
  await button("Delete deck").click();
  await expect(button("Create")).toBeVisible();
  expect((await read()).some(d=>d.id===id)).toBe(false);
  await page.setViewportSize({width:390, height:844});
  await button("Decks").click();
  await button("Import").click();
  await page.getByLabel("Paste a deck list").fill("### Imported deck\nClass: COPPER\nFormat: Spellsource\n2x Doodles");
  await page.getByLabel("Paste a deck list").blur();
  await expect(button("Import deck")).toBeEnabled();
  await page.screenshot({path:info.outputPath("import-deck.png")});
  await button("Import deck").click();
  await expect(name).toHaveValue("Imported deck", {timeout:15000});
  const imported = new URL(page.url()).searchParams.get("deckId");
  await button("Duplicate").click();
  await expect(name).toHaveValue("Imported deck Copy", {timeout:15000});
  expect(new URL(page.url()).searchParams.get("deckId")).not.toBe(imported);
  await expect(page.getByText("2/30",{exact:true})).toBeVisible();
  await button("Delete").click();
  await button("Delete deck").click();
  await expect(page.getByRole("link",{name:/Imported deck Copy/})).toHaveCount(0);
  await page.locator('a[href*="deckId=' + imported + '"]').click();
  await expect(name).toHaveValue("Imported deck");
  await expect(page.getByText("2/30",{exact:true})).toBeVisible();
  await button("Delete").click();
  await button("Delete deck").click();
  await expect(button("Create")).toBeVisible();
});
