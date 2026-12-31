import React, {act} from "react";
import {createRoot} from "react-dom/client";
import {DeckCardRow} from "../../components/collection/deck-card-list";
import {CardResults, CurrentCards, rowsForDeck} from "../../components/authoring/DeckReply";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

test("restores a legacy Workshop deck from its catalogue definitions and adds repeated stacks once", () => {
  const id = "spell_backyard_portal";
  const stale = {cardId:id, count:1, cardDesc:{id, type:"HERO", name:"Backyard Portal", baseManaCost:0}};
  const free = {id:"spell_free", type:"SPELL", baseManaCost:0, name:"Free", heroClass:"ANY"};
  const portal = {id, type:"SPELL", baseManaCost:1, name:"Backyard Portal", heroClass:"AMBER"};
  const rows = rowsForDeck({name:"You Shall be a Be", cards:[stale,stale,{cardId:free.id, count:2, cardDesc:free}]}, {[id]:portal,[free.id]:free});
  expect(rows.map(r => [r.name,r.count,r.manaCost,r.card?.type])).toEqual([["Free",2,0,"SPELL"],["Backyard Portal",2,1,"SPELL"]]);
  expect(rowsForDeck({name:"Unknown",cardIds:["missing","missing"]},{})).toMatchObject([{cardId:"missing",count:2}]);
});

test.each([[0,"w1"], [12,"w2"], [100,"w3"], [1000,"w3_plus"]] as const)("prints compact combat badges for %i", (value, suffix) => {
  const card = {id:"minion_test", type:"MINION", name:"Fixture", baseAttack:value, baseHp:value};
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(<DeckCardRow entry={{cardId:card.id, name:card.name, count:1, card}}/>));
  const html = host.innerHTML;
  act(() => root.unmount());
  expect(html).toContain("stat_sword_" + suffix + ".png");
  expect(html).toContain("stat_health_pill_" + suffix + ".png");
  expect(html).toContain(`aria-label="Attack ${value}"`);
  expect(html).toContain(`aria-label="Health ${value}"`);
  expect(html).toContain(`>${value > 999 ? "999+" : value}</span>`);
});

test("a historical card can open the newly illustrated card without replacing the saved definition", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const saved = {cardKey:"sun", cardDesc:{id:"sun", type:"CLASS", name:"Sun Weaver"}};
  const current = {...saved, artHash:"a".repeat(64), cardDesc:{...saved.cardDesc, name:"Sun Weaver II"}};
  const show = (entries: Record<string, typeof saved>) => act(() => root.render(
    <CurrentCards.Provider value={entries}>
      <CardResults entries={{sun:saved}}/>
    </CurrentCards.Provider>
  ));
  try {
    show({sun:current});
    const button = [...host.querySelectorAll("button")].find(b => b.textContent === "View current");
    expect(button).toBeDefined();
    expect(host.querySelector('[aria-label="Inspect Sun Weaver"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Inspect Sun Weaver II"]')).toBeNull();
    act(() => button!.click());
    expect(host.querySelector('[role="region"] [aria-label="Inspect Sun Weaver II"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Inspect Sun Weaver"]')).not.toBeNull();
    act(() => button!.click());
    expect(host.querySelector('[aria-label="Inspect Sun Weaver"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Inspect Sun Weaver II"]')).toBeNull();
    show({sun:saved});
    expect(host.textContent).not.toContain("View current");
    show({});
    expect(host.textContent).not.toContain("View current");
  } finally { act(() => root.unmount()); }
});
