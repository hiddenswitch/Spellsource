/** @jest-environment node */
import {readOwnedArtResult} from "../../pages/api/art/generate";
import {storeContentAddressedArt} from "../../lib/s3-storage";
import sharp from "sharp";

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

it("keeps the particle limit across polling and returns only fitting private clips", async () => {
  mockRedis.get.mockResolvedValue(JSON.stringify({privateConcept: true, seed: 7, count: 3, particleSize: 5}));
  const make = (width: number) => sharp({create: {width, height: 1, channels: 4, background: "#7bddea"}})
    .extend({top: 8, bottom: 7, left: 3, right: 13 - width, background: "#00000000"}).png().toBuffer();
  const empty = await sharp({create: {width: 16, height: 16, channels: 4, background: "#00000000"}}).png().toBuffer();
  (global.fetch as jest.Mock).mockResolvedValueOnce(Response.json({save: {images:
    ["small.png", "big.png", "blank.png"].map(filename => ({filename}))}}));
  for (const image of [await make(5), await make(6), empty]) {
    (global.fetch as jest.Mock).mockResolvedValueOnce(new Response(new Uint8Array(image)));
  }
  const sink = jest.fn(async (_: Buffer, name?: string) => ({sha256: "a".repeat(64), artUrl: "/private/" + name}));
  const result = await readOwnedArtResult(job, owner, sink);
  expect(result?.particles?.map(p => p.status)).toEqual(["fit", "redraw", "empty"]);
  expect(result?.urls).toEqual(["/private/particle.png"]);
  expect(result?.items).toMatchObject([{width: 8, height: 8, scale: 8, seed: 7}]);
  expect(sink).toHaveBeenCalledTimes(2);
  expect(storeContentAddressedArt).not.toHaveBeenCalled();
  expect(JSON.parse(mockRedis.set.mock.calls[0][1]).result.urls).toEqual(result?.urls);
});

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
