import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import express from "express";
import { headers } from "../../tools/webgl/unity-headers.json";
import { registerGatewayRoutes } from "../src/gateway-routes";

async function gateway(t: TestContext) {
  const app = express();
  registerGatewayRoutes(app);
  app.post("/graphql", (_req, res) => res.sendStatus(200));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await once(server, "listening");
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

const preflight = (url: string, origin: string, requested = headers) => fetch(url, {
  method: "OPTIONS",
  headers: {
    origin,
    "access-control-request-method": "POST",
    "access-control-request-headers": requested.join(", "),
  },
});

test("Unity can preflight GraphQL and the collector on each supported site", async t => {
  const base = await gateway(t);
  for (const origin of ["https://spellsource.com", "https://www.spellsource.com", "https://playspellsource.com"]) {
    for (const route of ["/graphql", "/graphql/traces", "/traces"]) {
      const response = await preflight(base + route, origin);
      assert.equal(response.status, 204);
      assert.equal(await response.text(), "");
      const allow = (name: string) => response.headers.get("access-control-allow-" + name);
      assert.equal(allow("origin"), route === "/graphql" ? origin : "*");
      assert.equal(allow("credentials"), route === "/graphql" ? "true" : null);
      assert.ok(allow("methods")?.split(/,\s*/).includes("POST"));
      const allowed = allow("headers")?.toLowerCase().split(/,\s*/);
      for (const header of headers) assert.ok(allowed?.includes(header), route + " blocked " + header);
    }
  }
});

test("GraphQL exposes both success and authentication failure to the player", async t => {
  const url = await gateway(t) + "/graphql";
  const origin = "https://spellsource.com";
  for (const invalid of [false, true]) {
    const response = await fetch(url, {
      method: "POST",
      headers: invalid ? { origin, authorization: "Malformed" } : { origin },
    });
    assert.equal(response.status, invalid ? 401 : 200);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    assert.equal(response.headers.get("access-control-allow-credentials"), "true");
    assert.match(response.headers.get("vary") ?? "", /\bOrigin\b/i);
  }
});

test("GraphQL never reflects unapproved origins or arbitrary request headers", async t => {
  const url = await gateway(t) + "/graphql";
  for (const origin of ["null", "https://studio.apollographql.com", "https://spellsource.com.invalid", "http://spellsource.com"]) {
    for (const response of [await preflight(url, origin), await fetch(url, { method: "POST", headers: { origin } })]) {
      assert.equal(response.headers.get("access-control-allow-origin"), null);
      assert.equal(response.headers.get("access-control-allow-credentials"), null);
    }
  }
  const response = await preflight(url, "https://spellsource.com", ["x-unreviewed"]);
  assert.doesNotMatch(response.headers.get("access-control-allow-headers") ?? "", /x-unreviewed|\*/i);
});
