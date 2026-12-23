import { expect } from "@playwright/test";
import { queryUnityGameState, test, useGuestSession } from "./client";

test.use({trace:"off"});
test("a Workshop guest joins the unpublished opponent seat and reloads", async ({browser, page, request}, info) => {
  test.skip(process.env.WORKSHOP_E2E_OPPONENT !== "1", "Creates a private QA draft on the deployed server");
  test.setTimeout(240_000);
  const sender = await browser.newContext();
  try {
    const owner = await useGuestSession(await sender.newPage());
    const headers = {Authorization:"Bearer " + owner.token};
    const post = async (data:object, route = "projects") => {
      const response = await request.post("/api/authoring/" + route, {headers,data});
      expect(response.status()).toBeLessThan(300);
      return response.json();
    };
    const id = "minion_unpublished_visitor";
    const cardDesc = {id, name:"Unpublished Visitor", type:"MINION", heroClass:"ANY", rarity:"COMMON",
      baseManaCost:1, baseAttack:1, baseHp:2, description:"", collectible:true, set:"CUSTOM", fileFormatVersion:1};
    const {project} = await post({operation:"create_project", title:"QA opponent", initialCardsMap:{[id]:{cardKey:id,cardDesc}}});
    const player = {hp:30, maxHp:30, mana:3, maxMana:3, heroClass:"BLUE",
      handCardIds:["minion_hard_puncher"], deckCardIds:Array(15).fill("minion_hard_puncher")};
    const host = await post({operation:"start_match", mode:"BOT", webgl:true, projectId:project.id,
      expectedBaseRevisionId:project.headRevisionId, scenario:{seed:17, player0:player,
        player1:{...player,heroClass:"RED",handCardIds:[id]}}});
    try {
      const {token} = await post({operation:"invite_opponent", resumeToken:host.resumeToken}, "share-play");
      expect(Boolean(token)).toBe(true);
      await page.goto("/game#opponent=" + encodeURIComponent(token));
      const button = page.getByRole("button",{name:"Join match"});
      await expect(button).toBeVisible();
      await page.screenshot({path:info.outputPath("opponent.png")});
      const joined = page.waitForResponse(r => r.url().endsWith("/api/authoring/share-play"));
      await button.click();
      expect((await joined).status()).toBe(200);
      const checkHand = async () => expect.poll(async () => {
        const state = await queryUnityGameState(page);
        return state?.localPlayerId === 1 && state.localPlayer?.hand?.some(card => card.name === cardDesc.name);
      }, {timeout:90_000}).toBe(true);
      await checkHand();
      await page.screenshot({path:info.outputPath("opponent-hand.png")});
      const other = await request.post("/api/authoring/share-play", {data:{operation:"join_opponent", token}});
      expect(other.ok()).toBe(false);
      await page.reload();
      await checkHand();
    } finally {
      await request.post(owner.origin + "/graphql", {headers,data:{
        query:"mutation Retire($id:String!,$secret:String!){retireAuthoringMatch(sessionId:$id,playerSecret:$secret)}",
        variables:{id:host.session.id,secret:host.session.playerSecret}}});
    }
  } finally { await sender.close(); }
});
