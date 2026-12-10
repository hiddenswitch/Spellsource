/** @jest-environment node */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LargeCardFace, type FaceCard, SPELL_PORTRAIT } from "../lib/card-face/large-card";

test("spell faces use their particle portrait and ignore legacy combat defaults", () => {
  const card = { name: "Index Spark", type: "SPELL", baseManaCost: 1, baseAttack: 0, baseHp: 0, art: { sprite: { named: "Selkie" } } };
  const face = renderToStaticMarkup(<LargeCardFace card={card} />);
  expect(face).toContain(SPELL_PORTRAIT);
  expect(face).not.toContain("Selkie");
  expect(face).not.toContain("0/0");
});

test("a custom particle sheet retains its frame grid, alpha and authored particle color", () => {
  const hierarchy = { inlineTextures: [{ name: "spark", base64Png: "iVBORw0KGgo=", gridCols: 2, gridRows: 1 }], root: { children: [{ particleSystem: { main: { startColor: { color: { r: 1, g: 0.5, b: 1, a: 1 } } }, colorOverLifetime: { color: { colorKeys: [{ color: { r: 0.5, g: 0.5, b: 1, a: 0.8 } }] } } } }] } };
  const card: FaceCard = { type: "SPELL", art: { particleHierarchyJson: JSON.stringify(hierarchy) } };
  const markup = renderToStaticMarkup(<LargeCardFace card={card} />);
  expect(markup).toContain('feFuncG type="linear" slope="0.25"');
  expect(markup).toContain('feFuncA type="linear" slope="0.8"');
  expect(markup).toContain('width="2" height="1"');
  expect(markup).not.toContain(SPELL_PORTRAIT);
});

test("the large prefab renders a native-sized unit over its class-colored pedestal", () => {
  const face = renderToStaticMarkup(<LargeCardFace card={{ name: "Beruel", type: "MINION", heroClass: "TWILIGHT", rarity: "LEGENDARY", baseAttack: 1, baseHp: 3, attributes: { DEATHRATTLES: true } }} />);
  expect(face).toContain('data-card-portrait="true" x="88" y="139" width="46" height="68"');
  for (const status of ["Minion Icon", "Legendary Rarity", "Aftermath Icon"]) expect(face).toContain('aria-label="' + status + '"');
  expect(face).toContain('slope="0.5882352941176471"');
});

test("custom art uses its own dimensions and palette even without a named sprite", () => {
  const face = renderToStaticMarkup(<LargeCardFace card={{ name: "Test", type: "MINION", heroClass: "TWILIGHT", art: { primary: { r: 0.125, g: 0.5, b: 1 } } }} portrait="data:image/png;base64,fixture" portraitSize={[19, 27]} />);
  expect(face).toContain('data-card-portrait="true" x="92" y="153" width="38" height="54"');
  expect(face).toContain('slope="0.125"');
});

test("the two-line authored header keeps both words of Runeforged Aegis", () => {
  const face = renderToStaticMarkup(<LargeCardFace card={{ name: "Runeforged Aegis", type: "WEAPON" }} />);
  const title = face.split('data-card-lettering="Runeforged Aegis"')[1].split("</defs>")[0];
  expect(title.match(/<g><path/g)).toHaveLength(2);
});

test("catalogue cards with a missing default mana value show the same gem and zero as an explicit zero", () => {
  const card = { id: "spell_battlefield", name: "Battlefield", type: "SPELL" };
  const compact = renderToStaticMarkup(<LargeCardFace card={card} />);
  expect(compact).toContain("0 mana");
  expect(compact).toEqual(renderToStaticMarkup(<LargeCardFace card={{ ...card, baseManaCost: 0 }} />));
});

test("a tribal collection card keeps the native lower-tray label with its type and keyword", () => {
  const markup = renderToStaticMarkup(<LargeCardFace card={{ name: "Alien Ravager", type: "MINION", race: "BEAST", attributes: { WINDFURY: true } }} />);
  expect(markup).toContain('data-card-lettering="BEAST"');
  expect(markup).toContain('aria-label="Double Strike"');
  expect(renderToStaticMarkup(<LargeCardFace card={{ name: "Beruel", type: "MINION", race: "NONE" }} />)).not.toContain('data-card-lettering="NONE"');
});
