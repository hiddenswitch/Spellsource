/**
 * @jest-environment node
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  AUTHORING_FGA_DSL,
  HttpOpenFgaClient,
  InMemoryOpenFgaClient,
  fgaArtifact,
  fgaProject,
  fgaThread,
  fgaUser,
  type FgaObjectType,
  type FgaRelation,
  type FgaTupleKey,
} from "../../server/authoring/openfga-client";

interface RecordedRequest {
  method: string;
  url: string;
  body: Record<string, unknown>;
}

/**
 * Starts a local HTTP server implementing OpenFGA's v1 REST contract
 * (`/stores/:id/check`, `/stores/:id/write`, `/stores/:id/list-objects`, `/stores/:id/read`)
 * backed by the reference `InMemoryOpenFgaClient` evaluator.
 */
async function startMockOpenFgaServer(options?: { failNext?: boolean }) {
  const backing = new InMemoryOpenFgaClient();
  const requests: RecordedRequest[] = [];
  let failNext = Boolean(options?.failNext);

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const url = req.url || "";
    requests.push({ method: req.method || "GET", url, body });

    if (failNext) {
      failNext = false;
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: "unavailable", message: "simulated outage" }));
      return;
    }

    if (req.method === "GET" && url === "/stores") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ stores: [] }));
      return;
    }

    if (req.method === "POST" && url === "/stores") {
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "01JAUTOBOOTSTRAPSTORE00001", name: body.name }));
      return;
    }

    if (req.method === "GET" && url.includes("/authorization-models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ authorization_models: [] }));
      return;
    }

    if (req.method === "POST" && url.endsWith("/authorization-models")) {
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ authorization_model_id: "01JAUTOBOOTSTRAPMODEL00001" }));
      return;
    }

    if (req.method === "POST" && url.endsWith("/write")) {
      const writes = ((body.writes as { tuple_keys?: FgaTupleKey[] } | undefined)?.tuple_keys) ?? [];
      const deletes = ((body.deletes as { tuple_keys?: FgaTupleKey[] } | undefined)?.tuple_keys) ?? [];
      await backing.writeTuples(writes, deletes);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({}));
      return;
    }

    if (req.method === "POST" && url.endsWith("/check")) {
      const tuple = body.tuple_key as FgaTupleKey;
      const allowed = await backing.check(tuple);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ allowed }));
      return;
    }

    if (req.method === "POST" && url.endsWith("/list-objects")) {
      const objects = await backing.listObjects(
        String(body.user),
        body.relation as FgaRelation,
        body.type as FgaObjectType,
      );
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ objects }));
      return;
    }

    if (req.method === "POST" && url.endsWith("/read")) {
      const obj = String((body.tuple_key as { object?: string } | undefined)?.object ?? "");
      const direct = await backing.listDirectUsers(obj);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ tuples: direct.map((key) => ({ key })) }));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ code: "not_found" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    backing,
    requests,
    setFailNext: (v: boolean) => {
      failNext = v;
    },
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

describe("HttpOpenFgaClient HTTP wire contract and AUTHORING_FGA_DSL parity", () => {
  it("declares all required object types and relations in AUTHORING_FGA_DSL", () => {
    expect(AUTHORING_FGA_DSL).toContain("schema 1.1");
    expect(AUTHORING_FGA_DSL).toContain("type project");
    expect(AUTHORING_FGA_DSL).toContain("type thread");
    expect(AUTHORING_FGA_DSL).toContain("type artifact");
    expect(AUTHORING_FGA_DSL).toContain("type match_session");
    expect(AUTHORING_FGA_DSL).toContain("define can_delete_any_message: owner");
    expect(AUTHORING_FGA_DSL).toContain("or editor or viewer from project");
    expect(AUTHORING_FGA_DSL).toContain("or owner or viewer from project or viewer from thread");
  });

  it("matches InMemoryOpenFgaClient across writes, inheritance, wildcards, deletes, listObjects, and read", async () => {
    const srv = await startMockOpenFgaServer();
    try {
      const storeId = "01JSTORE000000000000000001";
      const modelId = "01JMODEL000000000000000001";
      const httpClient = new HttpOpenFgaClient({
        apiUrl: `${srv.baseUrl}/`,
        storeId,
        modelId,
      });
      const memClient = new InMemoryOpenFgaClient();

      const owner = fgaUser("owner-1");
      const editor = fgaUser("editor-2");
      const viewer = fgaUser("viewer-3");
      const anon = fgaUser("anon-4");
      const proj = fgaProject("proj-1");
      const thread1 = fgaThread("thread-1");
      const thread2 = fgaThread("thread-2");
      const cardArtifact = fgaArtifact("proj-1", "minion_rat_hatch");

      const initialTuples: FgaTupleKey[] = [
        { user: owner, relation: "owner", object: proj },
        { user: proj, relation: "project", object: thread1 },
        { user: proj, relation: "project", object: thread2 },
        { user: proj, relation: "project", object: cardArtifact },
        { user: thread1, relation: "thread", object: cardArtifact },
        { user: editor, relation: "editor", object: thread1 },
        { user: viewer, relation: "viewer", object: thread1 },
      ];

      await Promise.all([
        httpClient.writeTuples(initialTuples),
        memClient.writeTuples(initialTuples),
      ]);

      // Verify wire payload includes storeId and authorization_model_id
      expect(srv.requests[0]).toMatchObject({
        method: "POST",
        url: `/stores/${storeId}/write`,
        body: {
          authorization_model_id: modelId,
          writes: { tuple_keys: initialTuples },
        },
      });

      const checks: Array<[FgaTupleKey, boolean]> = [
        // Owner inherits full control on project, both threads, and artifact
        [{ user: owner, relation: "can_manage_sharing", object: proj }, true],
        [{ user: owner, relation: "can_delete_any_message", object: thread1 }, true],
        [{ user: owner, relation: "can_delete_any_message", object: thread2 }, true],
        [{ user: owner, relation: "can_view", object: cardArtifact }, true],
        // Editor on thread1 can edit thread1 and view its artifact, but NOT manage sharing, NOT rewind, NOT view thread2
        [{ user: editor, relation: "can_edit", object: thread1 }, true],
        [{ user: editor, relation: "can_view", object: thread1 }, true],
        [{ user: editor, relation: "can_view", object: cardArtifact }, true],
        [{ user: editor, relation: "can_manage_sharing", object: thread1 }, false],
        [{ user: editor, relation: "can_delete_any_message", object: thread1 }, false],
        [{ user: editor, relation: "can_view", object: thread2 }, false],
        [{ user: editor, relation: "can_edit", object: proj }, false],
        // Viewer on thread1 can view thread1 and its artifact, cannot edit thread1, cannot see thread2
        [{ user: viewer, relation: "can_view", object: thread1 }, true],
        [{ user: viewer, relation: "can_edit", object: thread1 }, false],
        [{ user: viewer, relation: "can_view", object: cardArtifact }, true],
        [{ user: viewer, relation: "can_view", object: thread2 }, false],
        // Stranger cannot see anything
        [{ user: anon, relation: "can_view", object: thread1 }, false],
        [{ user: anon, relation: "can_view", object: cardArtifact }, false],
      ];

      for (const [tuple, expected] of checks) {
        const [httpAllowed, memAllowed] = await Promise.all([
          httpClient.check(tuple),
          memClient.check(tuple),
        ]);
        expect(httpAllowed).toBe(expected);
        expect(memAllowed).toBe(expected);
      }

      // Grant wildcard public view on artifact only -> anon can view artifact, still cannot view thread1
      const publicTuple: FgaTupleKey = { user: fgaUser("*"), relation: "viewer", object: cardArtifact };
      await Promise.all([
        httpClient.writeTuples([publicTuple]),
        memClient.writeTuples([publicTuple]),
      ]);
      expect(await httpClient.check({ user: anon, relation: "can_view", object: cardArtifact })).toBe(true);
      expect(await httpClient.check({ user: anon, relation: "can_view", object: thread1 })).toBe(false);

      // listObjects parity
      const [httpThreads, memThreads] = await Promise.all([
        httpClient.listObjects(editor, "can_edit", "thread"),
        memClient.listObjects(editor, "can_edit", "thread"),
      ]);
      expect(httpThreads).toEqual([thread1]);
      expect(memThreads).toEqual(httpThreads);

      // listDirectUsers filtering by relation
      const directEditors = await httpClient.listDirectUsers(thread1, ["editor"]);
      expect(directEditors).toEqual([{ user: editor, relation: "editor", object: thread1 }]);

      // Revoking editor tuple immediately removes access
      await Promise.all([
        httpClient.writeTuples([], [{ user: editor, relation: "editor", object: thread1 }]),
        memClient.writeTuples([], [{ user: editor, relation: "editor", object: thread1 }]),
      ]);
      expect(await httpClient.check({ user: editor, relation: "can_edit", object: thread1 })).toBe(false);
      expect(await memClient.check({ user: editor, relation: "can_edit", object: thread1 })).toBe(false);

      // Non-2xx response throws a clear error
      srv.setFailNext(true);
      await expect(
        httpClient.check({ user: owner, relation: "can_view", object: thread1 }),
      ).rejects.toThrow(/OpenFGA \/stores\/.*\/check failed \(503\)/);

      // Auto-bootstrap mode (OPENFGA_API_URL set without pre-existing storeId/modelId)
      const autoClient = new HttpOpenFgaClient({ apiUrl: srv.baseUrl });
      await autoClient.writeTuples([
        { user: fgaUser("owner-auto"), relation: "owner", object: fgaProject("proj-auto") },
      ]);
      expect(
        await autoClient.check({
          user: fgaUser("owner-auto"),
          relation: "can_manage_sharing",
          object: fgaProject("proj-auto"),
        })
      ).toBe(true);
      expect(
        srv.requests.some(
          (r) =>
            r.method === "POST" &&
            r.url === "/stores/01JAUTOBOOTSTRAPSTORE00001/authorization-models" &&
            r.body.schema_version === "1.1"
        )
      ).toBe(true);
    } finally {
      await srv.close();
    }
  });
});
