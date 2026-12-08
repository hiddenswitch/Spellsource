/** @jest-environment node */
import {
  DEFAULT_AUTHORING_SANDBOX_IMAGE,
  KubernetesAuthoringSandboxClient,
  safeKubernetesSubject,
  userSandboxNamespace,
} from "../../server/authoring/k8s-sandbox-client";

class MockK8sApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(`K8s API ${status}: ${message}`);
    this.status = status;
  }
}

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

describe("KubernetesAuthoringSandboxClient idempotent tenant provisioning", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env.K8S_API_SERVER_URL = "https://k8s.cluster.local:6443";
    process.env.K8S_CONTROLLER_BEARER_TOKEN = "controller-sa-jwt";
    process.env.AUTHORING_CONTROLLER_NAMESPACE = "spellsource";
    delete process.env.AUTHORING_SANDBOX_PULL_SECRET;
    delete process.env.AUTHORING_SANDBOX_IMAGE;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    jest.restoreAllMocks();
  });

  function createNotFoundFromClient(client: KubernetesAuthoringSandboxClient, status: number, msg: string): Error {
    // Match KubernetesApiError prototype used internally by k8s-sandbox-client
    const proto = Object.getPrototypeOf(new MockK8sApiError(status, msg));
    void proto;
    // Trigger a real KubernetesApiError class reference by inspecting k8sHttpsJson or matching via constructor
    void client;
    return new MockK8sApiError(status, msg);
  }

  it("provisions missing namespace, pull secret, serviceaccount, RBAC, and zero-egress SandboxTemplate before minting TokenRequest", async () => {
    const subject = "2f528a63-3080-4fa4-8593-c0931188c335";
    const ns = userSandboxNamespace(subject);
    const client = new KubernetesAuthoringSandboxClient({
      userSub: subject,
      projectId: "proj-123",
    });

    // Capture the real internal KubernetesApiError class by invoking k8sHttpsJson against an unreachable local port or constructing via helper
    let RealK8sErrorCtor: new (status: number, message: string) => Error;
    const store = new Map<string, Record<string, unknown>>();
    store.set("/api/v1/namespaces/spellsource/secrets/harbor", {
      type: "kubernetes.io/dockerconfigjson",
      data: { ".dockerconfigjson": "e30=" },
    });

    const calls: Array<{ method: string; path: string; body?: any }> = [];

    // Extract internal KubernetesApiError class cleanly from module execution
    const origHttps = require("https");
    jest.spyOn(origHttps, "request").mockImplementationOnce((_opts: any, cb: any) => {
      const { EventEmitter } = require("events");
      const req = new EventEmitter() as any;
      req.write = () => {};
      req.end = () => {
        const res = new EventEmitter() as any;
        res.statusCode = 404;
        cb(res);
        res.emit("data", Buffer.from("not found"));
        res.emit("end");
      };
      return req;
    });
    try {
      await (client as any).k8sHttpsJson({
        url: "https://k8s.cluster.local:6443/probe",
        method: "GET",
        bearerToken: "probe",
      });
    } catch (e: any) {
      RealK8sErrorCtor = e.constructor;
    }
    jest.restoreAllMocks();

    jest.spyOn(client as any, "k8sHttpsJson").mockImplementation(async (req: any) => {
      const parsed = new URL(req.url);
      calls.push({ method: req.method, path: parsed.pathname, body: req.body });

      if (req.method === "GET") {
        const existing = store.get(parsed.pathname);
        if (!existing) {
          throw new RealK8sErrorCtor(404, `NotFound: ${parsed.pathname}`);
        }
        return existing;
      }

      if (req.method === "POST") {
        if (parsed.pathname.endsWith("/token")) {
          // Assert all 6 tenant resources already exist before TokenRequest fires!
          expect(store.has(`/api/v1/namespaces/${ns}`)).toBe(true);
          expect(store.has(`/api/v1/namespaces/${ns}/secrets/harbor`)).toBe(true);
          expect(store.has(`/api/v1/namespaces/${ns}/serviceaccounts/sandbox-runner`)).toBe(true);
          expect(
            store.has(`/apis/rbac.authorization.k8s.io/v1/namespaces/${ns}/roles/sandbox-runner`)
          ).toBe(true);
          expect(
            store.has(
              `/apis/rbac.authorization.k8s.io/v1/namespaces/${ns}/rolebindings/sandbox-runner`
            )
          ).toBe(true);
          expect(
            store.has(
              `/apis/extensions.agents.x-k8s.io/v1alpha1/namespaces/${ns}/sandboxtemplates/spellsource-authoring-sandbox`
            )
          ).toBe(true);
          return { status: { token: "minted-tenant-jwt" } };
        }
        const name = req.body?.metadata?.name;
        const key = `${parsed.pathname}/${name}`;
        store.set(key, req.body);
        return req.body;
      }

      if (req.method === "PATCH") {
        const cur = store.get(parsed.pathname) ?? {};
        const merged = { ...cur, ...req.body };
        store.set(parsed.pathname, merged);
        return merged;
      }

      throw createNotFoundFromClient(client, 500, "unexpected method");
    });

    const token = await (client as any).mintTenantSandboxToken(ns);
    expect(token).toBe("minted-tenant-jwt");

    const createdNs = store.get(`/api/v1/namespaces/${ns}`) as any;
    expect(createdNs.metadata.labels["app.kubernetes.io/part-of"]).toBe(
      "spellsource-authoring-sandbox"
    );

    const createdSa = store.get(`/api/v1/namespaces/${ns}/serviceaccounts/sandbox-runner`) as any;
    expect(createdSa.automountServiceAccountToken).toBe(false);

    const createdRole = store.get(
      `/apis/rbac.authorization.k8s.io/v1/namespaces/${ns}/roles/sandbox-runner`
    ) as any;
    expect(createdRole.rules).toEqual([
      {
        apiGroups: ["extensions.agents.x-k8s.io"],
        resources: ["sandboxclaims"],
        verbs: ["create", "get", "patch"],
      },
      {
        apiGroups: ["agents.x-k8s.io"],
        resources: ["sandboxes"],
        verbs: ["get"],
      },
      {
        apiGroups: [""],
        resources: ["pods/exec"],
        verbs: ["get", "create"],
      },
    ]);

    const createdTpl = store.get(
      `/apis/extensions.agents.x-k8s.io/v1alpha1/namespaces/${ns}/sandboxtemplates/spellsource-authoring-sandbox`
    ) as any;
    expect(createdTpl.spec.envVarsInjectionPolicy).toBe("Disallowed");
    expect(createdTpl.spec.networkPolicyManagement).toBe("Managed");
    expect(createdTpl.spec.networkPolicy).toEqual({ ingress: [], egress: [] });
    expect(createdTpl.spec.podTemplate.spec.automountServiceAccountToken).toBe(false);
    expect(createdTpl.spec.podTemplate.spec.imagePullSecrets).toEqual([{ name: "harbor" }]);
    expect(createdTpl.spec.podTemplate.spec.securityContext.runAsUser).toBe(1000);
    expect(createdTpl.spec.podTemplate.spec.containers[0].image).toBe(
      DEFAULT_AUTHORING_SANDBOX_IMAGE
    );
    expect(
      createdTpl.spec.podTemplate.spec.containers[0].securityContext.readOnlyRootFilesystem
    ).toBe(true);
    expect(
      createdTpl.spec.podTemplate.spec.containers[0].securityContext.capabilities.drop
    ).toEqual(["ALL"]);

    // Second call is completely idempotent (no duplicate POSTs on existing resources)
    calls.length = 0;
    const token2 = await (client as any).mintTenantSandboxToken(ns);
    expect(token2).toBe("minted-tenant-jwt");
    const postPaths = calls.filter((c) => c.method === "POST").map((c) => c.path);
    expect(postPaths).toEqual([`/api/v1/namespaces/${ns}/serviceaccounts/sandbox-runner/token`]);

    // Image upgrade triggers merge-PATCH on SandboxTemplate
    const upgradedClient = new KubernetesAuthoringSandboxClient({
      userSub: subject,
      projectId: "proj-123",
      sandboxImage: "harbor.appmana.com/appmana-shared/spellsource-authoring-sandbox:0.10.17",
    });
    jest
      .spyOn(upgradedClient as any, "k8sHttpsJson")
      .mockImplementation((client as any).k8sHttpsJson);
    calls.length = 0;
    await (upgradedClient as any).mintTenantSandboxToken(ns);
    const patchCalls = calls.filter((c) => c.method === "PATCH");
    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0].path).toBe(
      `/apis/extensions.agents.x-k8s.io/v1alpha1/namespaces/${ns}/sandboxtemplates/spellsource-authoring-sandbox`
    );
    expect(patchCalls[0].body.spec.podTemplate.spec.containers[0].image).toBe(
      "harbor.appmana.com/appmana-shared/spellsource-authoring-sandbox:0.10.17"
    );
  });

  it("refuses to provision sandbox RBAC or templates inside reserved system namespaces", async () => {
    const client = new KubernetesAuthoringSandboxClient({
      userSub: "admin",
      projectId: "proj-1",
    });
    await expect(client.ensureTenantSandboxEnvironment("spellsource", "tok")).rejects.toThrow(
      /reserved namespace/
    );
    await expect(client.ensureTenantSandboxEnvironment("kube-system", "tok")).rejects.toThrow(
      /reserved namespace/
    );
  });
});
