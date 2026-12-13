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
