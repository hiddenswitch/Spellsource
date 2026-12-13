/** @jest-environment node */
import { SpellsourceToolCore, type SpellsourceToolCoreContext } from "../../server/authoring/core/tool-core";
import { createAuthoringAgentTools } from "../../server/authoring/tools";
import sandboxRuntime from "../../server/authoring/sandbox-runtime.json";

const originalFetch = global.fetch;
const env = process.env;
const context = {} as SpellsourceToolCoreContext;
const descriptors = new SpellsourceToolCore(context).getCanonicalToolDescriptors();
const search = descriptors.find(tool => tool.name === "search_spellsource")!;
const read = descriptors.find(tool => tool.name === "read_spellsource_source")!;
const request = jest.fn();

beforeEach(() => {
  process.env = { ...env, AUTHORING_SOURCE_URL: "http://index.test" };
  delete process.env.AUTHORING_ENGINE_COMMIT;
  global.fetch = request.mockReset();
});

afterEach(() => {
  global.fetch = originalFetch;
  process.env = env;
  jest.restoreAllMocks();
});

test("a cold compiler search retries a temporary outage once within a single deadline", async () => {
  const deadline = jest.spyOn(AbortSignal, "timeout");
  request.mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json([]));
  const response = await search.execute({ query: "FreezeSpell" });
  expect(response.structured).toEqual({ commit: sandboxRuntime.sourceRevision, result: [] });
  expect(request).toHaveBeenCalledTimes(2);
  expect(deadline).toHaveBeenCalledWith(90_000);
  const [url, options] = request.mock.calls[0];
  expect(url.href).toBe(`http://index.test/api/authoring/source/search?q=FreezeSpell&commit=${sandboxRuntime.sourceRevision}`);
  expect(options).toMatchObject({ redirect: "error", cache: "no-store" });
  expect(request.mock.calls[1][1].signal).toBe(options.signal);
});

test("a dropped connection cannot change the commit of a follow-up read", async () => {
  const hit = { path: "spells/AddAttributeSpell.java", start: 17, commit: "a".repeat(40) };
  request.mockResolvedValueOnce(Response.json([hit]))
    .mockRejectedValueOnce(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }))
    .mockResolvedValueOnce(Response.json(hit));
  const found = await search.execute({ query: "AddAttributeSpell", revision: "develop" });
  expect(found.structured.commit).toBe(hit.commit);
  expect(request.mock.calls[0][0].searchParams.get("commit")).toBe("develop");
  await read.execute({ ...hit, commit: found.structured.commit });
  expect(request).toHaveBeenCalledTimes(3);
  for (const [url] of request.mock.calls.slice(1)) {
    expect(url.pathname).toBe("/api/authoring/source/read");
    expect(url.searchParams.get("commit")).toBe(hit.commit);
    expect(url.searchParams.get("path")).toBe(hit.path);
  }
});

test.each([[404, 1], [503, 2]])("HTTP %d fails after %d request(s)", async (status, calls) => {
  request.mockResolvedValue(new Response(null, { status }));
  await expect(search.execute({ query: "FreezeSpell" })).rejects.toThrow(`HTTP ${status}`);
  expect(request).toHaveBeenCalledTimes(calls);
});

test("chat Stop aborts an active search without retrying", async () => {
  const tools = createAuthoringAgentTools(context);
  const controller = new AbortController();
  request.mockImplementationOnce((_, { signal }: RequestInit) => new Promise((_, reject) => {
    signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
  }));
  const result = tools.search_spellsource.execute!(
    { query: "FreezeSpell", revision: "compiler" },
    { toolCallId: "source-search", messages: [], context: {}, abortSignal: controller.signal }
  );
  controller.abort(new Error("Stopped by designer"));
  await expect(result).rejects.toThrow("Stopped by designer");
  expect(request).toHaveBeenCalledTimes(1);
});

test("a timed-out index does not report an empty search or retry indefinitely", async () => {
  const deadline = new AbortController();
  jest.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  request.mockImplementationOnce(() => {
    deadline.abort();
    return Promise.reject(deadline.signal.reason);
  });
  await expect(search.execute({ query: "FreezeSpell" })).rejects.toThrow("Engine source search timed out");
  expect(request).toHaveBeenCalledTimes(1);
});
