import "./tracing";
import "./config";
import { createServer } from "node:http";
import express from "express";
import { graphqlHost, graphqlPort, isProduction, spellsourceHost, spellsourcePort } from "./config";
import { pgPool } from "./graphile.config";
import { authenticate } from "./auth";
import cors from "cors";
import { setupApolloServer } from "./apollo-server";
import { registerTracesProxyRoutes } from "./traces-proxy";

(async () => {
  console.log("Starting express server");
  const app = express();
  let ready = false;
  app.get("/", (req, res) => {
    res.send("Healthy");
  });
  app.get("/readiness", (req, res) => {
    if (ready) {
      res.send("Ready");
    } else {
      res.status(503).send("GraphQL schema is not ready");
    }
  });

  if (!isProduction) {
    app.use(cors());
  }

  // Proxy content-addressed card artwork (/art/:sha256.png) from spellsource-server
  // so clean Unity and WebGL clients whose GraphQlUrl points to spellsource-graphql
  // retrieve assigned custom art directly with immutable ETag caching (#1959).
  app.get("/art/:file", cors(), async (req, res) => {
    const file = String(req.params.file ?? "");
    if (!/^[0-9a-f]{64}\.png$/i.test(file)) {
      res.status(404).end();
      return;
    }
    try {
      const headers: Record<string, string> = {};
      const ifNoneMatch = req.headers["if-none-match"];
      if (typeof ifNoneMatch === "string" && ifNoneMatch) {
        headers["If-None-Match"] = ifNoneMatch;
      }
      const upstream = await fetch(
        `http://${spellsourceHost}:${spellsourcePort}/art/${encodeURIComponent(file.toLowerCase())}`,
        { headers }
      );
      const etag = upstream.headers.get("etag");
      const cacheControl = upstream.headers.get("cache-control");
      const contentType = upstream.headers.get("content-type");
      if (etag) res.setHeader("ETag", etag);
      if (cacheControl) res.setHeader("Cache-Control", cacheControl);
      if (contentType) res.setHeader("Content-Type", contentType);
      if (upstream.status === 304) {
        res.status(304).end();
        return;
      }
      if (!upstream.ok) {
        res.status(upstream.status).end();
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.status(200).send(buf);
    } catch {
      res.status(502).end();
    }
  });

  registerTracesProxyRoutes(app);

  app.use(`/graphql`, authenticate);

  const server = createServer(app);
  server.on("error", () => {});
  server.listen(graphqlPort, graphqlHost);
  console.log(`Server listening at http://${graphqlHost}:${graphqlPort}`);

  // Ensure schema ready
  while (true) {
    try {
      await pgPool.query(`
        select success
        from hiddenswitch.flyway_schema_history
        order by installed_rank desc
        limit 1
      `);
      break;
    } catch (e) {
      console.log("Schema not ready yet, retrying in 10s");
      await new Promise((resolve) => setTimeout(resolve, 10e3));
    }
  }

  await setupApolloServer(app, server);
  ready = true;

  console.log("Postgraphile ready");
})();
