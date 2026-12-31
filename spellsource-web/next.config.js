const { version } = require("./package.json")

/**
 * @type {import("next").NextConfig}
 */
const nextConfig = {
  env: { NEXT_PUBLIC_WEBSITE_VERSION: version },
  transpilePackages: ["spellsource-protos", "spellsource-threejs"],
  serverExternalPackages: [
    "@mastra/core",
    "@mastra/ai-sdk",
    "@mastra/observability",
    "@mastra/otel-bridge",
    "@mastra/otel-exporter",
    "@opentelemetry/api",
    "@opentelemetry/api-logs",
    "@opentelemetry/core",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/instrumentation",
    "@opentelemetry/instrumentation-http",
    "@opentelemetry/instrumentation-ioredis",
    "@opentelemetry/instrumentation-undici",
    "@opentelemetry/resources",
    "@opentelemetry/sdk-node",
    "@opentelemetry/sdk-trace-base",
    "@opentelemetry/sdk-trace-node",
    "@opentelemetry/semantic-conventions",
    "@appmana-public/mastra-provider-kubernetes",
    "@kubernetes/client-node",
    "ws",
  ],
  webpack: (config) => {
    // camelCase style names from css modules
    // https://stackoverflow.com/questions/74038400/convert-css-module-kebab-case-class-names-to-camelcase-in-next-js
    config.module.rules
      .find(({ oneOf }) => !!oneOf)
      .oneOf.filter(({ use }) => JSON.stringify(use)?.includes("css-loader"))
      .reduce((acc, { use }) => acc.concat(use), [])
      .forEach(({ options }) => {
        if (options.modules) {
          options.modules.exportLocalsConvention = "camelCase"
        }
      })

    config.resolve.fallback = { fs: false, path: false }
    config.experiments.topLevelAwait = true

    return config
  },
  headers: async () => ["/authoring/:path*", "/artwork-editor", "/static/besprited/:path*", "/static/wasm/:path*"].map(source => ({
    source,
    headers: [
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
      { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
    ],
  })),
  redirects: () => [
    {
      source: "/:path*",
      has: [{ type: "host", value: "playspellsource.com" }],
      destination: "https://spellsource.com/:path*",
      permanent: true,
    },
    {
      source: "/:path*",
      has: [{ type: "host", value: "www.playspellsource.com" }],
      destination: "https://spellsource.com/:path*",
      permanent: true,
    },
    {
      source: "/javadoc",
      destination: "/javadoc/index.html",
      permanent: true,
    },
  ],
  rewrites: async () => [
    {
      source: "/art/:file",
      destination: "/api/art/:file",
    },
  ],
}

module.exports = nextConfig
