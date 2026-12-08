/** @jest-environment node */
import { safeKubernetesSubject, userSandboxNamespace } from "../../server/authoring/k8s-sandbox-client";

describe("authoring sandbox tenant names", () => {
  it("retains existing namespace names for ordinary Keycloak subjects", () => {
    const subject = "2f528a63-3080-4fa4-8593-c0931188c335";
    expect(userSandboxNamespace(subject)).toBe(`user-${subject}-sandbox`);
  });

  it("keeps distinct external subjects separate after DNS encoding", () => {
    const subjects = ["steam:123", "steam-123", "Steam-123", "!!!", "guest",
      "x".repeat(42) + "1", "x".repeat(42) + "2"];
    const names = subjects.map(safeKubernetesSubject);
    expect(new Set(names).size).toBe(subjects.length);
    for (const name of names) expect(name).toMatch(/^[a-z0-9][a-z0-9-]{0,40}[a-z0-9]$/);
    expect(safeKubernetesSubject(names[0])).not.toBe(names[0]);
  });

  it("rejects namespace templates that would share a tenant", () => {
    const before = process.env.AUTHORING_SANDBOX_NAMESPACE_TEMPLATE;
    try {
      process.env.AUTHORING_SANDBOX_NAMESPACE_TEMPLATE = "shared";
      expect(() => userSandboxNamespace("artist")).toThrow(/\{sub\}/);
    } finally {
      if (before === undefined) delete process.env.AUTHORING_SANDBOX_NAMESPACE_TEMPLATE;
      else process.env.AUTHORING_SANDBOX_NAMESPACE_TEMPLATE = before;
    }
  });
});
