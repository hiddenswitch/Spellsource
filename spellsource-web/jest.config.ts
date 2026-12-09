import type { JestConfigWithTsJest } from "ts-jest";

export default {
  preset: "ts-jest/presets/js-with-ts",
  testEnvironment: "jsdom",
  testMatch: ["<rootDir>/src/**/*.test.ts", "<rootDir>/src/**/*.test.tsx"],
  moduleNameMapper: {
    "\\.(css|less|sass|scss)$": "identity-obj-proxy",
    "\\.(gif|ttf|eot|svg|png|jpg|jpeg|webp|woff|woff2)$": "<rootDir>/__mocks__/file-mock.js",
  },
  transformIgnorePatterns: [
    "/node_modules/(?!(?:@ai-sdk|ai|zod|@workflow|@standard-schema|@vercel)/)",
  ],
} as JestConfigWithTsJest;
