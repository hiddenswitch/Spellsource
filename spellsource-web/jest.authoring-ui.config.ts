import type { JestConfigWithTsJest } from "ts-jest";
import baseConfig from "./jest.config";

const authoringUiConfig: JestConfigWithTsJest = {
  ...baseConfig,
  coverageProvider: "v8",
  transformIgnorePatterns: [
    "/node_modules/(?!(?:@jsquash|@ai-sdk|ai|zod|@workflow|@standard-schema|@vercel|@assistant-ui|react-resizable-panels|@mastra|@opentelemetry|yaml|@aws-sdk|@smithy|uuid|@appmana-public|@kubernetes|jsonpath-plus|@jsep-plugin|jsep|openid-client|jose|oauth4webapi|rfc4648)/)",
  ],
  moduleNameMapper: {
    ...(baseConfig.moduleNameMapper ?? {}),
    "\\.(css|less|sass|scss)$": "identity-obj-proxy",
  },
  collectCoverageFrom: [
    "<rootDir>/src/components/authoring/UnityBridgeController.ts",
    "<rootDir>/src/components/authoring/AuthoringMultimediaCard.tsx",
    "<rootDir>/src/components/authoring/ConversationSwitcherBar.tsx",
    "<rootDir>/src/components/authoring/UnityAuthoringEmbed.tsx",
  ],
  coverageThreshold: {
    global: {
      branches: 80,
      functions: 85,
      lines: 85,
      statements: 85,
    },
  },
};

export default authoringUiConfig;
