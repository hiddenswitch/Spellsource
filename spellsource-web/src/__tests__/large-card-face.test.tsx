/** @jest-environment node */
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { HandCardImage } from "../lib/card-face/hand-card-image";
import { handEntity } from "../lib/card-face/hand-entity";
import { renderCardImage } from "../server/card-image";
import { requestHandPng } from "../server/native-hand-worker";

jest.mock("../server/native-hand-worker", () => ({ requestHandPng: jest.fn() }));
const request = requestHandPng as jest.MockedFunction<typeof requestHandPng>;
const spark = { id: "spell_index_spark", name: "Index Spark", type: "SPELL", description: "Deal 1 damage to the enemy hero.", heroClass: "ANY", rarity: "COMMON", art: { sprite: { named: "Selkie" } } };

test("a published tile and authorized share embed reference native images", () => {
  expect(renderToStaticMarkup(<HandCardImage card={spark} />)).toContain("/api/try/card-image?cardId=spell_index_spark");
  expect(renderToStaticMarkup(<HandCardImage card={spark} imageUrl="/api/try/card-image?projectId=P&amp;rev=2" />)).toContain("projectId=P");
  expect(renderToStaticMarkup(<HandCardImage card={spark} draft />)).not.toContain("/api/try/card-image");
});

test("zero-cost spell keeps its particle hierarchy and omits legacy combat data", () => {
  const card = { ...spark, baseManaCost: 0, baseAttack: 0, baseHp: 0, art: { ...spark.art, particleHierarchyJson: "{}" } };
  const entity = handEntity(card);
  expect(entity).toMatchObject({ entityType: "CARD", cardType: "SPELL", manaCost: 0, baseManaCost: 0, rarity: "COMMON", art: { particleHierarchyJson: "{}" } });
  expect(entity.art.sprite?.named).toBe("Selkie");
  expect(handEntity({...card,description:"Deal $[2] damage.",art:{particleHierarchyJson:"{}"}})).toMatchObject({description:"Deal 2 damage.", art:{particleHierarchyJson:"{}"}});
  expect(entity.attack).toBeUndefined();
  expect(entity.hp).toBeUndefined();
  expect(handEntity({ ...card, baseManaCost: undefined })).toEqual(entity);
});

test("the game entity carries the real unit portrait, class colors, tribe and keywords", () => {
  const entity = handEntity({ id: "minion_alien_ravager", name: "Alien Ravager", type: "MINION", baseAttack: 2, baseHp: 5, race: "BEAST", attributes: { WINDFURY: true }, art: { sprite: { named: "Mothman" } } });
  expect(entity).toMatchObject({ cardType: "MINION", attack: 2, hp: 5, tribes: ["BEAST"], windfury: true, art: { sprite: { named: "Mothman" } } });
});

test("a worker failure is retryable, identical successes coalesce and a new draft repaints", async () => {
  const png = readFileSync(path.join(__dirname, "fixtures/native-hand-spark.png"));
  request.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue(png);
  await expect(renderCardImage(spark)).rejects.toThrow("Unavailable");
  const [first, second] = await Promise.all([renderCardImage(spark), renderCardImage(spark)]);
  expect(first).toEqual(second);
  expect(first).toEqual(png); // No intermediate resize before the browser chooses the display size.
  await renderCardImage({ ...spark, description: "Deal 2 damage." });
  expect(request).toHaveBeenCalledTimes(3);
  expect(JSON.parse(request.mock.calls[2][0]).entity.description).toBe("Deal 2 damage.");
});

test("checks the grid dimensions of inline sprite references before native rendering", async () => {
  const base64Png = readFileSync(path.join(__dirname, "fixtures/native-hand-spark.png")).toString("base64");
  const particleHierarchyJson = JSON.stringify({ root: { particleSystem: { renderer: { sprite: { base64Png, gridCols: 32, gridRows: 32 } } } } });
  await expect(renderCardImage({ ...spark, art: { particleHierarchyJson } })).rejects.toThrow("Too many particle frames.");
});
