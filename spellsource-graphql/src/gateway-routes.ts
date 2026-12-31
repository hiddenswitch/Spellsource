import type { Application } from "express";
import { authenticate } from "./auth";
import { origins, requestHeaders } from "./browser-cors.json";
import { registerTracesProxyRoutes } from "./traces-proxy";

export function registerGatewayRoutes(app: Application): void {
  // The public collector owns /graphql/traces, including its OPTIONS response.
  registerTracesProxyRoutes(app);

  // Preflight has no bearer token. Put CORS ahead of authentication so the
  // player can also read a 401 and distinguish it from a network interruption.
  app.use("/graphql", (req, res, next) => {
    res.vary("Origin");
    const origin = req.headers.origin;
    if (origin && origins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", requestHeaders.join(", "));
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  }, authenticate);
}
