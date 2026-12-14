/** @jest-environment node */
import {comfyHeaders} from "../../server/comfy-identity";
import {readComfyOutputs,submitComfyGraph,readComfyImage,comfyCatalogue} from "../../server/comfy-client";
import sharp from "sharp";

const originalFetch = global.fetch;
const mode = process.env.COMFY_AUTH_MODE;
beforeEach(()=>{process.env.COMFY_AUTH_MODE="exchange";});
afterEach(()=>{
  if (mode===undefined) delete process.env.COMFY_AUTH_MODE;
  else process.env.COMFY_AUTH_MODE=mode;
  global.fetch=originalFetch;
  jest.useRealTimers();
});
const credential = (token:string) => Response.json({access_token:token,expires_in:60,token_type:"Bearer"});

test("separate sessions exchange once, renew before expiry and never fall back on a rejected exchange",async()=>{
  jest.useFakeTimers();
  const request = jest.fn().mockResolvedValueOnce(credential("first"))
    .mockResolvedValueOnce(credential("second")).mockResolvedValueOnce(credential("new"))
    .mockResolvedValueOnce(new Response(null,{status:401})).mockResolvedValueOnce(credential("recovered"));
  global.fetch=request;
  const [a,b,c] = await Promise.all([comfyHeaders("a"),comfyHeaders("a"),comfyHeaders("b")]);
  expect(a).toEqual({Authorization:"Bearer first"});
  expect(b).toEqual(a);
  expect(c).toEqual({Authorization:"Bearer second"});
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][1].body.get("audience")).toBe("comfyui");
  jest.advanceTimersByTime(51000);
  expect(await comfyHeaders("a")).toEqual({Authorization:"Bearer new"});
  await expect(comfyHeaders("b")).rejects.toThrow("authorize");
  expect(await comfyHeaders("b")).toEqual({Authorization:"Bearer recovered"});
  await expect(comfyHeaders()).rejects.toThrow("required");
});

test("catalogue, submit, status and image reads all use only the exchanged credential",async()=>{
  const png=await sharp({create:{width:2,height:2,channels:4,background:"red"}}).png().toBuffer();
  const prompt_id="83af028b-3915-4f57-a3ff-e685447e39be";
  const request=jest.fn().mockResolvedValueOnce(credential("limited"))
    .mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({prompt_id},{status:202}))
    .mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(new Response(new Uint8Array(png)));
  global.fetch=request;
  const options={accessToken:"web-session"};
  await comfyCatalogue(options);
  await submitComfyGraph({},options);
  await readComfyOutputs(prompt_id,options);
  await readComfyImage({filename:"art.png"},options);
  expect(request).toHaveBeenCalledTimes(5);
  for (const [,init] of request.mock.calls.slice(1)) {
    expect(init.headers.Authorization).toBe("Bearer limited");
    expect(init.redirect).toBe("error");
  }
});

test("long-lived issuer credentials require a fresh exchange within five minutes", async () => {
  jest.useFakeTimers();
  global.fetch=jest.fn().mockResolvedValueOnce(Response.json({access_token:"session",expires_in:31536000,token_type:"Bearer"}))
    .mockResolvedValueOnce(new Response(null,{status:401}));
  await comfyHeaders("long-session");
  jest.advanceTimersByTime(300000);
  await expect(comfyHeaders("long-session")).rejects.toThrow("authorize");
});

const connectionTimeout = () => Object.assign(new TypeError("fetch failed"), {cause: {code: "UND_ERR_CONNECT_TIMEOUT"}});
const promptId = "83af028b-3915-4f57-a3ff-e685447e39be";

const advance = (ms: number) => (jest as unknown as {advanceTimersByTimeAsync(ms: number): Promise<void>}).advanceTimersByTimeAsync(ms);

test("waits through a two-minute rollout and retries the same graph and prompt after readiness", async () => {
  jest.useFakeTimers();
  const request = jest.fn().mockResolvedValueOnce(credential("first")).mockRejectedValueOnce(connectionTimeout());
  for (let n = 0; n < 23; n++) request.mockResolvedValueOnce(new Response(null, {status: 503}));
  request.mockResolvedValueOnce(new Response(null)).mockResolvedValueOnce(credential("refreshed"))
    .mockResolvedValueOnce(Response.json({prompt_id: promptId}, {status: 202}))
    .mockRejectedValueOnce(connectionTimeout()).mockResolvedValueOnce(new Response(null))
    .mockResolvedValueOnce(Response.json({done: {}}));
  global.fetch = request;
  const options = {accessToken: "recoverable"};
  const submitted = submitComfyGraph({}, options);
  await advance(120000);
  expect(await submitted).toBe(promptId);
  const reading = readComfyOutputs(promptId, options);
  await advance(5000);
  expect(await reading).toEqual({done: {}});
  const calls = request.mock.calls.filter(([url]) => String(url).includes("/api/v1/prompts"));
  expect(calls).toHaveLength(4);
  expect(calls[0][1].body).toEqual(calls[1][1].body);
  expect(calls[1][1].headers.Authorization).toBe("Bearer refreshed");
  expect(calls[2][0]).toBe(calls[3][0]);
  expect(calls[3][0]).toMatch(new RegExp(promptId + "$"));
});

test("an ambiguous failure after submission never duplicates the job", async () => {
  const reset = Object.assign(new TypeError("fetch failed"), {cause: {code: "UND_ERR_SOCKET"}});
  global.fetch = jest.fn().mockResolvedValueOnce(credential("limited")).mockRejectedValue(reset);
  await expect(submitComfyGraph({}, {accessToken: "reset"})).rejects.toBe(reset);
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

test("persistent connect timeouts have a bounded wait and a safe message", async () => {
  jest.useFakeTimers();
  global.fetch = jest.fn().mockResolvedValueOnce(credential("limited")).mockRejectedValue(connectionTimeout());
  const result = expect(readComfyImage({filename: "test.png"}, {accessToken: "offline"})).rejects.toThrow("couldn't connect to the art service");
  await advance(180000);
  await result;
  expect(global.fetch).toHaveBeenCalledTimes(38);
});

test("cancelling a pending submission stops the wait before another POST", async () => {
  jest.useFakeTimers();
  const controller = new AbortController();
  global.fetch = jest.fn().mockResolvedValueOnce(credential("limited")).mockRejectedValue(connectionTimeout());
  const result = expect(submitComfyGraph({}, {accessToken: "cancel", signal: controller.signal})).rejects.toMatchObject({name: "AbortError"});
  await advance(1000);
  controller.abort();
  await result;
  expect(global.fetch).toHaveBeenCalledTimes(2);
});
