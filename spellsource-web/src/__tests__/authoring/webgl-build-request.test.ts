import {readBuildDescriptor} from "../../lib/webgl-build-request";

const original = global.fetch;
const request = jest.fn();
beforeEach(() => {
  global.fetch = request.mockReset();
});
afterEach(() => {
  global.fetch = original;
});

test("a failed connection and unavailable gateway recover within three descriptor reads", async () => {
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce({status: 503}).mockResolvedValue({status: 200});
  const load = readBuildDescriptor("/api/webgl/build", new AbortController().signal);
  expect((await load).status).toBe(200);
  expect(request).toHaveBeenCalledTimes(3);
});

test("missing builds fail immediately and unmount cancels a retry", async () => {
  const controller = new AbortController();
  request.mockResolvedValueOnce({status: 404}).mockResolvedValue({status: 502});
  expect((await readBuildDescriptor("/build", controller.signal)).status).toBe(404);
  const load = expect(readBuildDescriptor("/build", controller.signal)).rejects.toMatchObject({name: "AbortError"});
  await Promise.resolve();
  controller.abort();
  await load;
  expect(request).toHaveBeenCalledTimes(2);
});
