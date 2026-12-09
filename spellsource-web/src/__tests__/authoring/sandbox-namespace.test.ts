/** @jest-environment node */
import {
  DEFAULT_AUTHORING_SANDBOX_NAMESPACE,
  KubernetesApiError,
  KubernetesAuthoringSandboxClient,
  authoringSandboxNamespace,
  projectSandboxName,
  sandboxOwnerHash,
} from "../../server/authoring/k8s-sandbox-client";

describe("spellsource-users static sandbox namespace and claim naming", () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("defaults to spellsource-users and rejects reserved system namespaces", () => {
    delete process.env.AUTHORING_SANDBOX_NAMESPACE;
    expect(authoringSandboxNamespace()).toBe(DEFAULT_AUTHORING_SANDBOX_NAMESPACE);
    expect(authoringSandboxNamespace()).toBe("spellsource-users");

    for (const reserved of ["spellsource", "kube-system", "default", "flux-system", "appmana"]) {
      process.env.AUTHORING_SANDBOX_NAMESPACE = reserved;
      expect(() => authoringSandboxNamespace()).toThrow(/reserved namespace/);
    }

    process.env.AUTHORING_SANDBOX_NAMESPACE = "INVALID_UPPER";
    expect(() => authoringSandboxNamespace()).toThrow(/valid DNS label/);
  });

  it.each(["java", "groovy"] as const)("requires a compiler daemon to produce a %s artifact", async (language) => {
    delete process.env.KUBERNETES_SERVICE_HOST;
    delete process.env.K8S_API_SERVER_URL;
    delete process.env.AUTHORING_REQUIRE_K8S_SANDBOX;
    delete process.env.SANDBOX_SOCKET_PATH;
    delete process.env.AUTHORING_SANDBOX_UNIX_SOCKET;
    const client = new KubernetesAuthoringSandboxClient({ userSub: "user", projectId: "project" });
    const result = await client.compileCardScript({
      language,
      moduleId: "example",
      source: "class Example { public static int onCast(SpellHost api, int p, int s, int t, int v) { return v; } }",
    });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.join(" ")).toMatch(/sandbox daemon/);
    expect(result.base64Payload).toBeUndefined();
  });

  it("produces collision-free DNS-1123 SandboxClaim names across users and projects", () => {
    const subjects = [
      "2f528a63-3080-4fa4-8593-c0931188c335",
      "steam:123",
      "steam-123",
      "Steam-123",
      "!!!",
      "x".repeat(64) + "1",
      "x".repeat(64) + "2",
    ];
    const claims = subjects.map((sub) => projectSandboxName(sub, "same-project-id"));
    expect(new Set(claims).size).toBe(subjects.length);

    for (const claim of claims) {
      expect(claim.length).toBeLessThanOrEqual(63);
      expect(claim).toMatch(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
    }

    // Same user with two projects differing only in punctuation/case stays separate
    expect(projectSandboxName("user-a", "My_Project")).not.toBe(
      projectSandboxName("user-a", "my-project")
    );
  });
});

describe("KubernetesAuthoringSandboxClient claim lifecycle in spellsource-users", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env.K8S_API_SERVER_URL = "https://k8s.cluster.local:6443";
    process.env.K8S_CONTROLLER_BEARER_TOKEN = "web-sa-jwt";
    delete process.env.AUTHORING_SANDBOX_NAMESPACE;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    jest.restoreAllMocks();
  });

  it("creates SandboxClaim in spellsource-users without runtime namespace/RBAC calls and enforces owner-hash", async () => {
    const subject = "2f528a63-3080-4fa4-8593-c0931188c335";
    const projectId = "proj-123";
    const claimName = projectSandboxName(subject, projectId);
    const client = new KubernetesAuthoringSandboxClient({
      userSub: subject,
      projectId,
    });

    const K8sError = KubernetesApiError;
    const store = new Map<string, Record<string, any>>();
    const calls: Array<{ method: string; path: string }> = [];

    store.set(`/apis/agents.x-k8s.io/v1alpha1/namespaces/spellsource-users/sandboxes/sbx-assigned-1`, {
      metadata: {
        name: "sbx-assigned-1",
        annotations: {
          "agents.x-k8s.io/pod-name": "pod-sbx-assigned-1",
        },
      },
    });

    jest
      .spyOn(client as unknown as { k8sHttpsJson: (req: any) => Promise<any> }, "k8sHttpsJson")
      .mockImplementation(async (req: any) => {
        const parsed = new URL(req.url);
        calls.push({ method: req.method, path: parsed.pathname });

        if (req.method === "GET") {
          const item = store.get(parsed.pathname);
          if (!item) throw new K8sError(404, `NotFound: ${parsed.pathname}`);
          return item;
        }
        if (req.method === "POST") {
          const created = {
            ...req.body,
            status: {
              sandbox: { name: "sbx-assigned-1" },
              conditions: [{ type: "Ready", status: "True" }],
            },
          };
          store.set(`${parsed.pathname}/${req.body.metadata.name}`, created);
          return created;
        }
        if (req.method === "PATCH") {
          const cur = store.get(parsed.pathname);
          if (!cur) throw new K8sError(404, `NotFound: ${parsed.pathname}`);
          const next = { ...cur, spec: { ...cur.spec, ...req.body.spec } };
          store.set(parsed.pathname, next);
          return next;
        }
        throw new K8sError(500, "unexpected");
      });

    const pod = await (client as any).ensureSandboxReady("spellsource-users", claimName, "web-sa-jwt");
    expect(pod).toBe("pod-sbx-assigned-1");

    // Zero namespace, secret, role, rolebinding, template, or TokenRequest calls
    for (const c of calls) {
      expect(c.path.startsWith("/apis/extensions.agents.x-k8s.io/v1alpha1/namespaces/spellsource-users/") ||
             c.path.startsWith("/apis/agents.x-k8s.io/v1alpha1/namespaces/spellsource-users/")).toBe(true);
    }

    const savedClaim = store.get(
      `/apis/extensions.agents.x-k8s.io/v1alpha1/namespaces/spellsource-users/sandboxclaims/${claimName}`
    )!;
    expect(savedClaim.metadata.labels["spellsource.appmana.com/owner-hash"]).toBe(
      sandboxOwnerHash(subject)
    );

    // Second invocation renews lease via PATCH after verifying owner-hash
    const pod2 = await (client as any).ensureSandboxReady("spellsource-users", claimName, "web-sa-jwt");
    expect(pod2).toBe("pod-sbx-assigned-1");

    // Tampered owner-hash is rejected before renewal or exec
    savedClaim.metadata.labels["spellsource.appmana.com/owner-hash"] = sandboxOwnerHash("other-user");
    await expect(
      (client as any).ensureSandboxReady("spellsource-users", claimName, "web-sa-jwt")
    ).rejects.toThrow(/owner-hash mismatch/);
  });
});
