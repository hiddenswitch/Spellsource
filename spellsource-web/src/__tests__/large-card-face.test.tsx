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

test("catalogue cards with a missing default mana value show the same gem and zero as an explicit zero", () => {
  const card = {id: "spell_battlefield", name: "Battlefield", type: "SPELL"};
  const compact = renderToStaticMarkup(<LargeCardFace card={card}/>);
  expect(compact).toContain("0 mana");
  expect(compact).toEqual(renderToStaticMarkup(<LargeCardFace card={{...card, baseManaCost: 0}}/>));
});
