import {rowsForDeck} from "../../components/authoring/DeckReply";

test("restores a legacy Workshop deck from its catalogue definitions and adds repeated stacks once", () => {
  const id = "spell_backyard_portal";
  const stale = {cardId:id, count:1, cardDesc:{id, type:"HERO", name:"Backyard Portal", baseManaCost:0}};
  const free = {id:"spell_free", type:"SPELL", baseManaCost:0, name:"Free", heroClass:"ANY"};
  const portal = {id, type:"SPELL", baseManaCost:1, name:"Backyard Portal", heroClass:"AMBER"};
  const rows = rowsForDeck({name:"You Shall be a Be", cards:[stale,stale,{cardId:free.id, count:2, cardDesc:free}]}, {[id]:portal,[free.id]:free});
  expect(rows.map(r => [r.name,r.count,r.manaCost,r.card?.type])).toEqual([["Free",2,0,"SPELL"],["Backyard Portal",2,1,"SPELL"]]);
  expect(rowsForDeck({name:"Unknown",cardIds:["missing","missing"]},{})).toMatchObject([{cardId:"missing",count:2}]);
});
