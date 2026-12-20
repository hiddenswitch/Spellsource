import fs from "node:fs";
import path from "node:path";
import type { JestConfigWithTsJest } from "ts-jest";

const localK8sProvider = path.resolve(
  __dirname,
  "node_modules/@appmana-public/mastra-provider-kubernetes/dist/index.js"
);
const hoistedK8sProvider = path.resolve(
  __dirname,
  "../node_modules/@appmana-public/mastra-provider-kubernetes/dist/index.js"
);

export default {
  preset: "ts-jest/presets/js-with-ts",
  testEnvironment: "jsdom",
  setupFiles: ["<rootDir>/jest.setup.cjs"],
  testMatch: ["<rootDir>/src/**/*.test.ts", "<rootDir>/src/**/*.test.tsx"],
  transform: {
    "^.+\\.[tj]sx?$": "ts-jest",
    "node_modules/@mastra/core/dist/.*\\.cjs$":
      "<rootDir>/jest-mastra-cjs-transformer.cjs",
  },
  moduleNameMapper: {
    "^@appmana-public/mastra-provider-kubernetes$": fs.existsSync(localK8sProvider)
      ? localK8sProvider
      : hoistedK8sProvider,
    "\\.(css|less|sass|scss)$": "identity-obj-proxy",
    "\\.(gif|ttf|eot|svg|png|jpg|jpeg|webp|woff|woff2)$": "<rootDir>/__mocks__/file-mock.js",
  },
  transformIgnorePatterns: [
    "/node_modules/(?!(?:@ai-sdk|ai|zod|@workflow|@standard-schema|@vercel|@mastra|@opentelemetry|yaml|@aws-sdk|@smithy|uuid|@appmana-public|@kubernetes|jsonpath-plus|@jsep-plugin|jsep|openid-client|jose|oauth4webapi|rfc4648|p-map|p-retry|aggregate-error|indent-string|clean-stack|is-network-error)/)",
  ],
} as JestConfigWithTsJest;
