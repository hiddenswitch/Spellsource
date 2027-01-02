/** @jest-environment jsdom */
import {newerWebsite,rememberRetry,retryKey,takeRetry} from "../../lib/website-update";
jest.mock("../../lib/public-config",()=>({websiteVersion:"0.10.213"}));

const original = globalThis.fetch;
afterEach(()=>{globalThis.fetch=original; sessionStorage.clear();});
test.each([["0.10.213",false],["0.10.212",false],["0.10.99",false],["0.10.214",true],["1.0.0",true],["?",false]])(
  "compare deployed version %s", async(version,expected)=>{
    globalThis.fetch=jest.fn().mockResolvedValue({ok:true,json:async()=>({version})});
    const signal=new AbortController().signal;
    await expect(newerWebsite(signal)).resolves.toBe(expected);
    expect(fetch).toHaveBeenCalledWith("/api/public-config?version=1",{cache:"no-store",signal});
  });
test("failed probe or stale retry marker does not replay a user request", async()=>{
  globalThis.fetch=jest.fn().mockRejectedValue(new Error("offline"));
  await expect(newerWebsite(new AbortController().signal)).resolves.toBe(false);
  rememberRetry("a","failed");
  expect(takeRetry("a")).toBeUndefined();
  const mark=(at:number)=>sessionStorage.setItem(retryKey("a"),JSON.stringify({at,version:"0.10.212",messageId:"failed"}));
  mark(Date.now()-150000);
  expect(takeRetry("a")).toBeUndefined();
  mark(Date.now());
  expect(takeRetry("b")).toBeUndefined();
  expect(takeRetry("a")).toEqual("failed");
  expect(takeRetry("a")).toBeUndefined();
});
