import { classpath, ensureJvm, importClass } from "java-bridge";
import path from "path";

let jvmInitialized = false;

function assertInProcessJvmAllowed(): void {
  const inKubernetes = Boolean(process.env.KUBERNETES_SERVICE_HOST);
  const explicitlyDisabled = process.env.SPELLSOURCE_DISABLE_INPROCESS_JVM === "true";
  const explicitlyAllowed = process.env.ALLOW_LEGACY_INPROCESS_JAVA_BRIDGE === "true";

  if ((inKubernetes || explicitlyDisabled) && !explicitlyAllowed) {
    throw new Error(
      "Unsafe in-process java-bridge is disabled in multi-tenant / Kubernetes environments because " +
        "TestMain.addCard mutates ClasspathCardCatalogue.INSTANCE globally. " +
        "Use KubernetesAuthoringSandboxClient (src/server/authoring/k8s-sandbox-client.ts) instead."
    );
  }
}

function initJvmOnce(): void {
  if (jvmInitialized) {
    return;
  }
  assertInProcessJvmAllowed();
  classpath.append(
    path.join(
      process.cwd(),
      "../spellsource-web-cardeditor-support/build/libs/spellsource-web-cardeditor-support-all.jar"
    )
  );
  ensureJvm({
    opts: [
      "--enable-preview",
      "--add-opens",
      "java.base/java.lang=ALL-UNNAMED",
      "--add-modules",
      "jdk.incubator.concurrent",
    ],
  });
  jvmInitialized = true;
}

/**
 * @deprecated Retired for multi-user authoring in favor of isolated per-user
 * `kubernetes-sigs/agent-sandbox` pods (`src/server/authoring/k8s-sandbox-client.ts`).
 * Retained only for standalone local single-user Blockly converter unit tests.
 */
export const java = {
  classpath: {
    push: (jarPath: string) => {
      assertInProcessJvmAllowed();
      classpath.append(jarPath);
    },
  },
  import: ((className: string) => {
    initJvmOnce();
    return importClass(className);
  }) as typeof importClass,
};
