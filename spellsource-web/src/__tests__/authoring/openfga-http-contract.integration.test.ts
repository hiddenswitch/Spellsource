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
  fgaGuest,
  fgaInvite,
  fgaInviteUserset,
  fgaMatchSession,
  fgaProject,
  fgaThread,
  fgaUser,
  type FgaCheckOptions,
  type FgaObjectType,
  type FgaRelation,
  type FgaTupleKey,
} from "../../server/authoring/openfga-client";

interface RecordedRequest {
  method: string;
  url: string;
  body: Record<string, unknown>;
}

async function startMockOpenFgaServer(options?: {
  failNext?: boolean;
  existingModels?: Array<{ id: string; type_definitions?: Array<{ type: string }> }>;
}) {
  const backing = new InMemoryOpenFgaClient();
  const requests: RecordedRequest[] = [];
  let failNext = Boolean(options?.failNext);
  let storedModels = options?.existingModels ? [...options.existingModels] : [];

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
      res.end(
        JSON.stringify({
          stores:
            storedModels.length > 0
              ? [{ id: "01JEXISTINGSTORE0000000001", name: "spellsource-authoring" }]
              : [],
        })
      );
      return;
    }

    if (req.method === "POST" && url === "/stores") {
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "01JAUTOBOOTSTRAPSTORE00001", name: body.name }));
      return;
    }

    if (req.method === "GET" && url.includes("/authorization-models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ authorization_models: storedModels }));
      return;
    }

    if (req.method === "POST" && url.endsWith("/authorization-models")) {
      const nextId = `01JUPGRADEDMODEL000000000${storedModels.length + 1}`;
      storedModels = [
        {
          id: nextId,
          type_definitions: body.type_definitions as Array<{ type: string }>,
        },
        ...storedModels,
      ];
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ authorization_model_id: nextId }));
      return;
    }

    if (req.method === "POST" && url.endsWith("/write")) {
      const writes =
        (body.writes as { tuple_keys?: FgaTupleKey[] } | undefined)?.tuple_keys ?? [];
      const deletes =
        (body.deletes as { tuple_keys?: FgaTupleKey[] } | undefined)?.tuple_keys ?? [];
      await backing.writeTuples(writes, deletes);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({}));
      return;
    }

    if (req.method === "POST" && url.endsWith("/check")) {
      const tuple = body.tuple_key as FgaTupleKey;
      const context = body.context as Record<string, unknown> | undefined;
      const allowed = await backing.check(tuple, context ? ({ context } as FgaCheckOptions) : undefined);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ allowed }));
      return;
    }

    if (req.method === "POST" && url.endsWith("/list-objects")) {
      const objects = await backing.listObjects(
        String(body.user),
        body.relation as FgaRelation,
        body.type as FgaObjectType
      );
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ objects }));
      return;
    }

    if (req.method === "POST" && url.endsWith("/read")) {
      const obj = String((body.tuple_key as { object?: string } | undefined)?.object ?? "");
      const allTuples = await backing.readObjectTuples(obj);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ tuples: allTuples.map((key) => ({ key })) }));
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
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}

describe("HttpOpenFgaClient HTTP wire contract and Single-Issuer AUTHORING_FGA_DSL parity", () => {
  it("declares user, guest, and invite object types and static guest write isolation in AUTHORING_FGA_DSL", () => {
    expect(AUTHORING_FGA_DSL).toContain("schema 1.1");
    expect(AUTHORING_FGA_DSL).toContain("type user");
    expect(AUTHORING_FGA_DSL).toContain("type guest");
    expect(AUTHORING_FGA_DSL).toContain("type invite");
    expect(AUTHORING_FGA_DSL).toContain("define redeemed_user: [user]");
    expect(AUTHORING_FGA_DSL).toContain("define redeemed_viewer: [user, guest]");
    expect(AUTHORING_FGA_DSL).toContain("type project");
    expect(AUTHORING_FGA_DSL).toContain("type thread");
    expect(AUTHORING_FGA_DSL).toContain("type artifact");
    expect(AUTHORING_FGA_DSL).toContain("type match_session");
    expect(AUTHORING_FGA_DSL).toContain("define can_delete_any_message: owner");
  });

  it("matches InMemoryOpenFgaClient across user/guest/invite indirection, revocation, conditions, and static guest write rejection", async () => {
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
      const guestRedeemed = fgaGuest("guest-9");
      const guestUnredeemed = fgaGuest("guest-unredeemed");
      const proj = fgaProject("proj-1");
      const thread1 = fgaThread("thread-1");
      const thread2 = fgaThread("thread-2");
      const cardArtifact = fgaArtifact("proj-1", "minion_rat_hatch");
      const viewInvite = fgaInvite("00000000-0000-4000-8000-000000000001");
      const match1 = fgaMatchSession("match-1");

      // Static type guard: guest principal can NEVER be written to editor, owner, redeemed_user, or dual_controller
      await expect(
        memClient.writeTuples([{ user: guestRedeemed, relation: "editor", object: thread1 }])
      ).rejects.toThrow(/OpenFGA type error/i);
      await expect(
        memClient.writeTuples([
          { user: guestRedeemed, relation: "redeemed_user", object: viewInvite },
        ])
      ).rejects.toThrow(/OpenFGA type error/i);
      await expect(
        memClient.writeTuples([
          { user: guestRedeemed, relation: "dual_controller", object: match1 },
        ])
      ).rejects.toThrow(/OpenFGA type error/i);

      const initialTuples: FgaTupleKey[] = [
        { user: owner, relation: "owner", object: proj },
        { user: proj, relation: "project", object: thread1 },
        { user: proj, relation: "project", object: thread2 },
        { user: proj, relation: "project", object: cardArtifact },
        { user: thread1, relation: "thread", object: cardArtifact },
        { user: editor, relation: "editor", object: thread1 },
        { user: viewer, relation: "viewer", object: thread1 },
        // Invite indirection for View-Only link
        { user: owner, relation: "creator", object: viewInvite },
        { user: "user:*", relation: "can_redeem_user", object: viewInvite },
        { user: "guest:*", relation: "can_redeem_guest", object: viewInvite },
        {
          user: fgaInviteUserset("00000000-0000-4000-8000-000000000001", "redeemed_viewer"),
          relation: "viewer",
          object: thread1,
        },
        { user: guestRedeemed, relation: "redeemed_viewer", object: viewInvite },
      ];

      await Promise.all([
        httpClient.writeTuples(initialTuples),
        memClient.writeTuples(initialTuples),
      ]);

      const checks: Array<[FgaTupleKey, boolean]> = [
        [{ user: owner, relation: "can_manage_sharing", object: proj }, true],
        [{ user: owner, relation: "can_delete_any_message", object: thread1 }, true],
        [{ user: editor, relation: "can_edit", object: thread1 }, true],
        [{ user: editor, relation: "can_view", object: thread2 }, false],
        // Redeemed guest can view thread1 and its artifact, CANNOT edit/steer/manage, CANNOT view thread2
        [{ user: guestRedeemed, relation: "can_redeem_guest", object: viewInvite }, true],
        [{ user: guestRedeemed, relation: "can_redeem_user", object: viewInvite }, false],
        [{ user: guestRedeemed, relation: "can_view", object: thread1 }, true],
        [{ user: guestRedeemed, relation: "can_view", object: cardArtifact }, true],
        [{ user: guestRedeemed, relation: "can_edit", object: thread1 }, false],
        [{ user: guestRedeemed, relation: "can_steer", object: thread1 }, false],
        [{ user: guestRedeemed, relation: "can_manage_sharing", object: thread1 }, false],
        [{ user: guestRedeemed, relation: "can_view", object: thread2 }, false],
        // Unredeemed guest who merely knows thread1 ID has ZERO access!
        [{ user: guestUnredeemed, relation: "can_view", object: thread1 }, false],
      ];

      for (const [tuple, expected] of checks) {
        const [httpAllowed, memAllowed] = await Promise.all([
          httpClient.check(tuple),
          memClient.check(tuple),
        ]);
        expect(httpAllowed).toBe(expected);
        expect(memAllowed).toBe(expected);
      }

      // Revoking the invite tuple on thread1 immediately revokes guestRedeemed while direct viewer-3 keeps access!
      const revokeLinkTuple: FgaTupleKey = {
        user: fgaInviteUserset("00000000-0000-4000-8000-000000000001", "redeemed_viewer"),
        relation: "viewer",
        object: thread1,
      };
      await Promise.all([
        httpClient.writeTuples([], [revokeLinkTuple]),
        memClient.writeTuples([], [revokeLinkTuple]),
      ]);
      expect(
        await httpClient.check({ user: guestRedeemed, relation: "can_view", object: thread1 })
      ).toBe(false);
      expect(
        await memClient.check({ user: guestRedeemed, relation: "can_view", object: thread1 })
      ).toBe(false);
      expect(
        await httpClient.check({ user: viewer, relation: "can_view", object: thread1 })
      ).toBe(true);

      // listObjects parity
      const [httpThreads, memThreads] = await Promise.all([
        httpClient.listObjects(editor, "can_edit", "thread"),
        memClient.listObjects(editor, "can_edit", "thread"),
      ]);
      expect(httpThreads).toEqual([thread1]);
      expect(memThreads).toEqual(httpThreads);

      // listDirectUsers excludes # usersets and wildcards
      const directEditors = await httpClient.listDirectUsers(thread1, ["editor"]);
      expect(directEditors).toEqual([{ user: editor, relation: "editor", object: thread1 }]);

      // Non-2xx response throws a clear error
      srv.setFailNext(true);
      await expect(
        httpClient.check({ user: owner, relation: "can_view", object: thread1 })
      ).rejects.toThrow(/OpenFGA \/stores\/.*\/check failed \(503\)/);
    } finally {
      await srv.close();
    }
  });

  it("automatically upgrades an existing v1 OpenFGA store whose latest model lacks guest and invite types", async () => {
    const srv = await startMockOpenFgaServer({
      existingModels: [
        {
          id: "01JLEGACYV1MODEL0000000001",
          type_definitions: [
            { type: "user" },
            { type: "project" },
            { type: "thread" },
            { type: "artifact" },
            { type: "match_session" },
          ],
        },
      ],
    });
    try {
      const client = new HttpOpenFgaClient({ apiUrl: srv.baseUrl });
      await client.writeTuples([
        { user: fgaUser("owner-auto"), relation: "owner", object: fgaProject("proj-auto") },
      ]);
      const modelPost = srv.requests.find(
        (r) =>
          r.method === "POST" &&
          r.url === "/stores/01JEXISTINGSTORE0000000001/authorization-models"
      );
      expect(modelPost).toBeDefined();
      const writtenTypes = (
        modelPost!.body.type_definitions as Array<{ type: string }>
      ).map((t) => t.type);
      expect(writtenTypes).toEqual(
        expect.arrayContaining(["user", "guest", "invite", "project", "thread", "artifact", "match_session"])
      );
      const writeReq = srv.requests.find(
        (r) => r.method === "POST" && r.url.endsWith("/write")
      );
      expect(writeReq?.body.authorization_model_id).toBe("01JUPGRADEDMODEL0000000002");
    } finally {
      await srv.close();
    }
  });
});
