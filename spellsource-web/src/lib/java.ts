export const RETIRED_INPROCESS_JVM_ERROR_MESSAGE =
  "Unsafe in-process JNI JVM bridge has been retired for multi-tenant safety because " +
  "TestMain.addCard mutates ClasspathCardCatalogue.INSTANCE globally across concurrent web users. " +
  "Use KubernetesAuthoringSandboxClient (src/server/authoring/k8s-sandbox-client.ts) instead.";

function throwRetiredInProcessJvmError(operation: string): never {
  throw new Error(`${RETIRED_INPROCESS_JVM_ERROR_MESSAGE} (attempted: ${operation})`);
}

/**
 * @deprecated Retired for multi-user authoring in favor of isolated per-user
 * `kubernetes-sigs/agent-sandbox` pods (`src/server/authoring/k8s-sandbox-client.ts`).
 */
export const java = {
  classpath: {
    push: (_jarPath: string): never => {
      return throwRetiredInProcessJvmError("java.classpath.push");
    },
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  import: <T = Record<string, (...args: any[]) => any>>(className: string): T => {
    return throwRetiredInProcessJvmError(`java.import(${className})`);
  },
};
