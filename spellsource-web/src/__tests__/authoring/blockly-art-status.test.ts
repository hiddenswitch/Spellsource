import { jest } from "@jest/globals";
import { generateArt } from "../../lib/art-generation";
import Blockly from "blockly";

jest.mock("blockly", () => ({ Blocks: {} }));
jest.mock("../../lib/blockly-utils", () => ({ argsList: () => [{ name: "counter", text: "" }, { name: "button", text: "Start" }] }));
jest.mock("../../components/blockly/field-button", () => ({}));

function start() {
  (Blockly.Blocks as any).test_art_poll = { json: {} };
  const block = {
    type: "test_art_poll", isDisposed: () => false, getInputTargetBlock: () => null,
    getFieldValue: () => "", setFieldValue: jest.fn(),
  };
  const field = { getSourceBlock: () => block };
  return { field, block, generation: generateArt(field) };
}

const response = (body: unknown) => ({ ok: true, json: async () => body } as Response);
const queued = { status: "QUEUED", statusUrl: "/api/art/generate?entry=123-0" };
const originalFetch = global.fetch;
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { global.fetch = originalFetch; jest.useRealTimers(); });

test("keeps polling the original job through a cold start and displays its terminal error", async () => {
  const fetch = jest.fn<typeof global.fetch>().mockResolvedValueOnce(response(queued))
    .mockResolvedValueOnce(response({status: "QUEUED"}))
    .mockResolvedValueOnce(response({status: "FAILED", error: "Reference unavailable"}));
  global.fetch = fetch;
  const { block, generation } = start();
  await jest.advanceTimersByTimeAsync(4500);
  await generation;
  expect(fetch.mock.calls.map(call => call[0])).toEqual(["/api/art/generate", queued.statusUrl, queued.statusUrl]);
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).async).toBe(true);
  expect(block.setFieldValue).toHaveBeenCalledWith("Reference unavailable", "counter");
});

test("Stop cancels the pending poll and restores the Start button", async () => {
  const fetch = jest.fn<typeof global.fetch>().mockResolvedValue(response(queued));
  global.fetch = fetch;
  const { field, block, generation } = start();
  await jest.advanceTimersByTimeAsync(1);
  await generateArt(field);
  await generation;
  await jest.advanceTimersByTimeAsync(4000);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(block.setFieldValue).toHaveBeenCalledWith("Start", "button");
});
