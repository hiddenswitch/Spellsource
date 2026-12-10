import type {StorybookConfig} from "@storybook/nextjs-vite";

const config: StorybookConfig = {
  framework: "@storybook/nextjs-vite",
  stories: ["../src-dev/stories/**/*.stories.tsx"],
  staticDirs: ["../public", "./public"],
  core: {disableTelemetry: true, disableWhatsNewNotifications: true},
  async viteFinal(vite) {
    return {...vite, server: {...vite.server, headers: {
      "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "credentialless",
    }}};
  },
};
export default config;
