// A successful OPTIONS alone cannot prove that the player can read the POST,
// especially when authentication returns early with a 401.
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { test } = require("node:test");
const { chromium } = require("@playwright/test");
const { headers } = require("./unity-headers.json");

test("the live site can read a GraphQL result and a rejected session in Chromium", { timeout: 45000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto("https://spellsource.com/", { waitUntil: "commit" });
  assert.equal(new URL(page.url()).origin, "https://spellsource.com");
  const trace = randomBytes(16).toString("hex");
  const span = randomBytes(8).toString("hex");
  const request = {
    accept: "application/graphql-response+json, application/json",
    "content-type": "application/json",
    traceparent: "00-" + trace + "-" + span + "-01",
    "uber-trace-id": trace + ":" + span + ":0:1",
  };
  // Use a deliberately malformed scheme. No account or token is involved.
  const rejected = { ...request, authorization: "Malformed" };
  assert.deepEqual(Object.keys(rejected).sort(), headers, "Update the browser probe for new Unity request headers");
  for (const [values, expected] of [[request, 200], [rejected, 401]]) {
    const status = await page.evaluate(async headers => {
      const response = await fetch("https://graphql.spellsource.com/graphql", {
        method: "POST", credentials: "include", headers, signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ query: "query TransportProbe { __typename }" }),
      });
      if (response.ok && (await response.json())?.data?.__typename !== "Query") {
        throw new Error("Missing GraphQL result");
      }
      return response.status;
    }, values);
    assert.equal(status, expected);
  }
});
