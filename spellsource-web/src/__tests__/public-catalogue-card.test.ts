import { getPublicCatalogueCard } from "../server/public-catalogue-card";

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

test("published card detail and sharing use the engine point lookup", async () => {
  const card = { name: "Beruel", baseManaCost: 1, baseAttack: 1, baseHp: 3 };
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      data: { catalogueCard: { id: "minion_beruel", cardScript: card } },
    }),
  });
  global.fetch = fetchMock;
  expect(await getPublicCatalogueCard("minion_beruel")).toEqual({ ...card, id: "minion_beruel" });
  const request = JSON.parse(fetchMock.mock.calls[0][1].body);
  expect(request.variables).toEqual({ id: "minion_beruel" });
  expect(request.query).toContain("catalogueCard(id:");
});

test("an absent card is absent, and catalogue outages remain distinguishable", async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { catalogueCard: null } }) })
    .mockResolvedValueOnce({ ok: false, json: async () => ({ errors: [{ message: "Service offline" }] }) });
  expect(await getPublicCatalogueCard("missing")).toBeUndefined();
  await expect(getPublicCatalogueCard("missing")).rejects.toThrow(/unavailable/);
});
