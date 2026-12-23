/** @jest-environment node */
import {matchStart} from "../../server/authoring/core/match-setup";
import {AuthoringGraphQLDataClient} from "../../server/authoring/graphql-data-client";

const player = {heroClass:"BLUE", hp:30, maxHp:30, mana:1, maxMana:1, handCardIds:["sample"], deckCardIds:[]};
const scenario = {seed:42, player0:player, player1:player};
const selected = {catalogueKey:"extra", formatName:"Example"};
const start = {mode:"BOT",scenario};
it("keeps ordinary play unchanged and requires a complete explicit catalogue selection", () => {
  expect(matchStart.parse(start)).toEqual(start);
  for (const partial of [{catalogueKey:"extra"},{formatName:"Example"}]) {
    expect(matchStart.safeParse({...start,scenario:{...scenario,...partial}}).success).toBe(false);
  }
  const request = {...start, scenario:{...scenario,...selected}};
  expect(matchStart.parse(request)).toEqual(request);
  expect(matchStart.safeParse({...request, opponentDecks:{mode:"collection"}}).success).toBe(false);
  expect(matchStart.safeParse({...request, fromSnapshotId:"saved"}).success).toBe(false);
});
it("uses the authenticated query for explicit lookups without falling back to the ordinary catalogue", async () => {
  const client = Object.create(AuthoringGraphQLDataClient.prototype);
  client.executeGraphQL = jest.fn().mockResolvedValue({authoringCatalogueCards:[{cardId:"sample", name:"Sample"}]});
  expect(await client.searchAuthoringCatalogue("extra","Example","sample",10)).toEqual({
    ...selected, items:[{cardId:"sample",cardDesc:{name:"Sample"},source:"extra"}],
  });
  expect(client.executeGraphQL).toHaveBeenCalledWith(expect.stringContaining("authoringCatalogueCards"), {...selected,query:"sample",limit:10});
});
