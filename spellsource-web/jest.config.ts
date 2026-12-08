import type { JestConfigWithTsJest } from "ts-jest";

export default {
  preset: "ts-jest/presets/js-with-ts",
  testEnvironment: "jsdom",
  testMatch: ["<rootDir>/src/**/*.test.ts", "<rootDir>/src/**/*.test.tsx"],
  transformIgnorePatterns: [
    "/node_modules/(?!(?:@ai-sdk|ai|zod|@workflow|@standard-schema|@vercel)/)",
  ],
} as JestConfigWithTsJest;
