/** @jest-environment node */
import {readOwnedArtResult} from "../../pages/api/art/generate";
import {storeContentAddressedArt} from "../../lib/s3-storage";

const mockRedis = {get: jest.fn(), set: jest.fn(), disconnect: jest.fn()};
jest.mock("ioredis", () => jest.fn(() => mockRedis));
jest.mock("../../lib/s3-storage", () => ({storeContentAddressedArt: jest.fn()}));
jest.mock("../../pages/api/auth/[...nextauth]", () => ({}));

const job = "9b109fab-781c-49a5-9e1d-b0ccb8eecac2";
const owner = "93966a35-1ce3-4970-b5da-e12d2603f245";
const fetchBefore = global.fetch;

beforeEach(() => {
  jest.clearAllMocks();
  mockRedis.get.mockResolvedValue(JSON.stringify({privateConcept: true, seed: 7, count: 1}));
  global.fetch = jest.fn();
});
afterEach(() => {global.fetch = fetchBefore;});

it("a status poll racing private generation cannot send the image to public art storage", async () => {
  expect(await readOwnedArtResult(job, owner)).toMatchObject({status: "QUEUED", urls: []});
  expect(global.fetch).not.toHaveBeenCalled();
  expect(storeContentAddressedArt).not.toHaveBeenCalled();
});

it("sends finished pixels only to the owner sink and saves a reference in the receipt", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=", "base64");
  const url = "/api/authoring/uploads?owner=" + owner + "&name=" + "a".repeat(64) + "-concept.png";
  (global.fetch as jest.Mock).mockResolvedValueOnce(Response.json({save:{images:[{filename:"concept.png"}]}}))
    .mockResolvedValueOnce(new Response(png));
  const sink = jest.fn(async () => ({sha256:"a".repeat(64), artUrl:url}));
  const result = await readOwnedArtResult(job, owner, sink);
  expect(sink).toHaveBeenCalledWith(png);
  expect(result?.urls).toEqual([url]);
  expect(mockRedis.set.mock.calls[0][1]).not.toContain(png.toString("base64"));
  expect(storeContentAddressedArt).not.toHaveBeenCalled();
});
