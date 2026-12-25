/** @jest-environment node */
import type { NextApiRequest, NextApiResponse } from "next";
import artifactHistoryHandler from "../../pages/api/authoring/artifact-history";
import { requireAuthoringGqlContext } from "../../server/authoring/request-auth";
import {
  listBespritedArtifactVersions,
  readBespritedArtifactVersionBytes,
  recordBespritedArtifactVersion,
} from "../../server/authoring/besprited-diff-webp";
import {
  callSandboxBespritedMcp,
  toSandboxWorkspaceAsepritePath,
} from "../../server/authoring/sandbox-besprited-client";
import { userUploadStore } from "../../server/authoring/user-files";

jest.mock("../../server/authoring/request-auth", () => {
  const actual = jest.requireActual("../../server/authoring/request-auth");
  return {
    queryText: actual.queryText,
    requireAuthoringGqlContext: jest.fn(),
  };
});

jest.mock("../../server/authoring/besprited-diff-webp", () => ({
  humanizeArtifactTitle: jest.fn((s: string) => `Title:${s}`),
  listBespritedArtifactVersions: jest.fn(),
  readBespritedArtifactVersionBytes: jest.fn(),
  recordBespritedArtifactVersion: jest.fn(),
}));

jest.mock("../../server/authoring/k8s-sandbox-client", () => ({
  KubernetesAuthoringSandboxClient: jest.fn().mockImplementation((cfg) => ({ cfg })),
}));

jest.mock("../../server/authoring/sandbox-besprited-client", () => ({
  callSandboxBespritedMcp: jest.fn(),
  toSandboxWorkspaceAsepritePath: jest.fn((p: string) => ({
    artifactName: p.replace(/^.*\//, ""),
    workspacePath: `/workspace/artifacts/${p.replace(/^.*\//, "")}`,
  })),
}));

jest.mock("../../server/authoring/user-files", () => ({
  userUploadStore: jest.fn(),
}));

const mockRequireCtx = requireAuthoringGqlContext as jest.Mock;
const mockListVersions = listBespritedArtifactVersions as jest.Mock;
const mockReadVersionBytes = readBespritedArtifactVersionBytes as jest.Mock;
const mockRecordVersion = recordBespritedArtifactVersion as jest.Mock;
const mockCallMcp = callSandboxBespritedMcp as jest.Mock;
const mockToSandboxPath = toSandboxWorkspaceAsepritePath as jest.Mock;
const mockUserUploadStore = userUploadStore as jest.Mock;

const SHA1 = "1".repeat(64);
const SHA2 = "2".repeat(64);

function makeRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown;
  let ended = false;
  const res = {
    setHeader: jest.fn((k: string, v: string) => {
      headers[k] = v;
      return res;
    }),
    status: jest.fn((code: number) => {
      statusCode = code;
      return res;
    }),
    json: jest.fn((payload: unknown) => {
      body = payload;
      ended = true;
      return res;
    }),
    end: jest.fn(() => {
      ended = true;
      return res;
    }),
  } as unknown as NextApiResponse;
  return { res, get: () => ({ headers, statusCode, body, ended }) };
}

let mockGqlClient: { getProject: jest.Mock; commitProjectPatch: jest.Mock };
let mockStore: { putNamedArtifact: jest.Mock; close: jest.Mock };

beforeEach(() => {
  jest.clearAllMocks();
  mockGqlClient = {
    getProject: jest.fn(),
    commitProjectPatch: jest.fn(),
  };
  mockRequireCtx.mockResolvedValue({
    auth: { userSub: "user-1", accessToken: "tok-1" },
    gqlClient: mockGqlClient,
  });
  mockStore = {
    putNamedArtifact: jest.fn().mockResolvedValue(undefined),
    close: jest.fn(),
  };
  mockUserUploadStore.mockReturnValue(mockStore);
});

describe("/api/authoring/artifact-history GET", () => {
  test("stops early when auth context fails", async () => {
    mockRequireCtx.mockImplementationOnce(async (_req: NextApiRequest, res: NextApiResponse) => {
      res.status(401).json({ error: "Authentication required" });
      return null;
    });
    const r = makeRes();
    await artifactHistoryHandler({ method: "GET", query: {} } as unknown as NextApiRequest, r.res);
    expect(r.get().statusCode).toBe(401);
  });

  test("returns 400 when projectId is missing and 404 when project not found", async () => {
    const r400 = makeRes();
    await artifactHistoryHandler({ method: "GET", query: {} } as unknown as NextApiRequest, r400.res);
    expect(r400.get().statusCode).toBe(400);
    expect(r400.get().body).toEqual({ error: "projectId is required." });

    mockGqlClient.getProject.mockResolvedValueOnce(null);
    const r404 = makeRes();
    await artifactHistoryHandler(
      { method: "GET", query: { projectId: "proj-missing" } } as unknown as NextApiRequest,
      r404.res
    );
    expect(r404.get().statusCode).toBe(404);
    expect(r404.get().body).toEqual({ error: "Project not found." });
  });

  test("combines besprited versions and deduplicated card revisions with thumbnail mapping", async () => {
    mockListVersions.mockResolvedValueOnce([
      {
        versionId: "ase_v2",
        title: "Ember Fox",
        summary: "Latest paint",
        createdAt: "2026-01-02T00:00:00Z",
        thumbnailUrl: "/api/authoring/uploads?artifact=v2.webp",
      },
      {
        versionId: "ase_v1",
        title: "Ember Fox",
        summary: "Initial",
        createdAt: "2026-01-01T00:00:00Z",
        thumbnailUrl: "/api/authoring/uploads?artifact=v1.webp",
      },
    ]);
    mockGqlClient.getProject.mockResolvedValueOnce({
      id: "proj-1",
      headRevisionId: "r3",
      revisions: [
        {
          id: "r3",
          revisionNumber: 3,
          summary: "",
          createdAt: "2026-01-03T00:00:00Z",
          cardsMap: {
            ember_fox: {
              artHash: SHA2,
              cardDesc: {
                name: "",
                art: { sprite: { named: `/art/${SHA2}.aseprite` } },
              },
            },
          },
        },
        {
          id: "r1",
          revisionNumber: 1,
          summary: "Created fox",
          createdAt: "2026-01-01T00:00:00Z",
          cardsMap: {
            ember_fox: {
              artHash: SHA1,
              cardDesc: {
                name: "Ember Fox",
                art: { sprite: { named: `/art/${SHA1}.png` } },
              },
            },
          },
        },
        {
          // Identical fingerprint to r1 — should be deduplicated
          id: "r2",
          revisionNumber: 2,
          summary: "Unrelated card change",
          createdAt: "2026-01-02T00:00:00Z",
          cardsMap: {
            ember_fox: {
              artHash: SHA1,
              cardDesc: {
                name: "Ember Fox",
                art: { sprite: { named: `/art/${SHA1}.png` } },
              },
            },
          },
        },
      ],
    });

    const r = makeRes();
    await artifactHistoryHandler(
      {
        method: "GET",
        query: { projectId: "proj-1", cardKey: "ember_fox", kind: "Artwork" },
      } as unknown as NextApiRequest,
      r.res
    );
    expect(r.get().statusCode).toBe(200);
    const versions = (r.get().body as any).versions;
    expect(versions).toHaveLength(4);
    expect(versions[0]).toMatchObject({ id: "ase_v2", source: "besprited", isCurrent: true });
    expect(versions[1]).toMatchObject({ id: "ase_v1", source: "besprited", isCurrent: false });
    expect(versions[2]).toMatchObject({
      id: "rev_r3",
      source: "revision",
      title: "Title:ember_fox",
      summary: "Revision 3",
      thumbnailUrl: `/art/${SHA2}.webp`,
      revisionNumber: 3,
      isCurrent: true,
    });
    expect(versions[3]).toMatchObject({
      id: "rev_r1",
      source: "revision",
      title: "Ember Fox",
      summary: "Created fox",
      thumbnailUrl: `/art/${SHA1}.png`,
      revisionNumber: 1,
      isCurrent: false,
    });
  });

  test("handles Effect and Script fingerprints, upload/unmapped thumbnails, and fallback current flag", async () => {
    mockGqlClient.getProject.mockResolvedValueOnce({
      id: "proj-1",
      headRevisionId: "r-missing-head",
      revisions: [
        {
          id: "r1",
          revisionNumber: 1,
          summary: "Added effect",
          createdAt: "2026-01-01T00:00:00Z",
          cardsMap: {
            spark: {
              cardDesc: {
                name: "Spark",
                art: {
                  sprite: { named: "/api/authoring/uploads?owner=u&name=x" },
                  particleHierarchyJson: '{"emitter":"fire"}',
                },
              },
            },
          },
        },
        {
          id: "r2",
          revisionNumber: 2,
          summary: "Same effect",
          createdAt: "2026-01-02T00:00:00Z",
          cardsMap: {
            spark: {
              cardDesc: {
                name: "Spark",
                art: {
                  sprite: { named: "built_in_sprite" },
                  particleHierarchyJson: '{"emitter":"fire"}',
                },
              },
            },
          },
        },
      ],
    });

    const rEffect = makeRes();
    await artifactHistoryHandler(
      {
        method: "GET",
        query: { projectId: "proj-1", cardKey: "spark", kind: "Effect" },
      } as unknown as NextApiRequest,
      rEffect.res
    );
    expect(mockListVersions).not.toHaveBeenCalled();
    expect(rEffect.get().statusCode).toBe(200);
    expect((rEffect.get().body as any).versions).toEqual([
      expect.objectContaining({
        id: "rev_r1",
        thumbnailUrl: "/api/authoring/uploads?owner=u&name=x",
        isCurrent: true,
      }),
    ]);

    mockGqlClient.getProject.mockResolvedValueOnce({
      id: "proj-1",
      headRevisionId: "r2",
      revisions: [
        {
          id: "r1",
          revisionNumber: 1,
          summary: "Initial script",
          createdAt: "2026-01-01T00:00:00Z",
          cardsMap: {
            spark: {
              cardDesc: { name: "Spark", art: { sprite: { named: "builtin_icon" } } },
              scriptModule: { code: "v1" },
            },
          },
        },
        {
          id: "r2",
          revisionNumber: 2,
          summary: "Updated script",
          createdAt: "2026-01-02T00:00:00Z",
          cardsMap: {
            spark: {
              cardDesc: { name: "Spark" },
              scriptModule: { code: "v2" },
            },
          },
        },
      ],
    });
    const rScript = makeRes();
    await artifactHistoryHandler(
      {
        method: "GET",
        query: { projectId: "proj-1", cardKey: "spark", kind: "Script" },
      } as unknown as NextApiRequest,
      rScript.res
    );
    expect(rScript.get().statusCode).toBe(200);
    const scriptVersions = (rScript.get().body as any).versions;
    expect(scriptVersions).toHaveLength(2);
    expect(scriptVersions[0]).toMatchObject({ id: "rev_r2", thumbnailUrl: undefined, isCurrent: true });
    expect(scriptVersions[1]).toMatchObject({ id: "rev_r1", thumbnailUrl: undefined, isCurrent: false });
  });
});

describe("/api/authoring/artifact-history POST (revert)", () => {
  test("validates body (object or JSON string) and project existence", async () => {
    const r400 = makeRes();
    await artifactHistoryHandler({ method: "POST", body: { projectId: "" } } as NextApiRequest, r400.res);
    expect(r400.get().statusCode).toBe(400);
    expect(r400.get().body).toEqual({ error: "Invalid artifact revert request." });

    mockGqlClient.getProject.mockResolvedValueOnce(null);
    const r404 = makeRes();
    await artifactHistoryHandler(
      {
        method: "POST",
        body: JSON.stringify({ projectId: "proj-1", versionId: "ase_1" }),
      } as NextApiRequest,
      r404.res
    );
    expect(r404.get().statusCode).toBe(404);
    expect(r404.get().body).toEqual({ error: "Project not found." });
  });

  test("reverts besprited ase_ version, handles missing version/bytes, and tolerates MCP error", async () => {
    mockGqlClient.getProject.mockResolvedValue({ id: "proj-1", headRevision: { cardsMap: {} } });

    mockListVersions.mockResolvedValueOnce([]);
    const rNoVer = makeRes();
    await artifactHistoryHandler(
      { method: "POST", body: { projectId: "proj-1", versionId: "ase_missing", cardKey: "fox" } } as NextApiRequest,
      rNoVer.res
    );
    expect(rNoVer.get().statusCode).toBe(404);
    expect(rNoVer.get().body).toEqual({ error: "Sprite version not found." });

    const targetVer = {
      versionId: "ase_v1",
      title: "Ember Fox",
      createdAt: "2026-01-01T12:00:00Z",
      asepriteUploadName: "fox-v1.aseprite",
      thumbnailUrl: "/thumb-v1.webp",
    };
    mockListVersions.mockResolvedValueOnce([targetVer]);
    mockReadVersionBytes.mockResolvedValueOnce(null);
    const rNoBytes = makeRes();
    await artifactHistoryHandler(
      { method: "POST", body: { projectId: "proj-1", versionId: "ase_v1" } } as NextApiRequest,
      rNoBytes.res
    );
    expect(rNoBytes.get().statusCode).toBe(404);
    expect(rNoBytes.get().body).toEqual({ error: "Stored sprite bytes unavailable." });

    const bytes = Buffer.from("ASEF-bytes");
    mockListVersions.mockResolvedValueOnce([targetVer]);
    mockReadVersionBytes.mockResolvedValueOnce(bytes);
    mockCallMcp.mockRejectedValueOnce(new Error("sandbox offline"));
    mockRecordVersion.mockResolvedValueOnce({
      versionId: "ase_v3",
      thumbnailUrl: "/thumb-v3.webp",
    });

    const rOk = makeRes();
    await artifactHistoryHandler(
      {
        method: "POST",
        body: { projectId: "proj-1", versionId: "ase_v1", filePath: "/workspace/artifacts/fox.aseprite" },
      } as NextApiRequest,
      rOk.res
    );
    expect(rOk.get().statusCode).toBe(200);
    expect(rOk.get().body).toEqual({
      ok: true,
      revertedSource: "besprited",
      versionId: "ase_v3",
      thumbnailUrl: "/thumb-v3.webp",
    });
    expect(mockToSandboxPath).toHaveBeenCalledWith("/workspace/artifacts/fox.aseprite");
    expect(mockStore.putNamedArtifact).toHaveBeenCalledWith("fox.aseprite", bytes, "application/octet-stream");
    expect(mockStore.close).toHaveBeenCalledTimes(1);

    // Fallback when recordBespritedArtifactVersion returns null
    mockListVersions.mockResolvedValueOnce([targetVer]);
    mockReadVersionBytes.mockResolvedValueOnce(bytes);
    mockCallMcp.mockResolvedValueOnce({ ok: true });
    mockRecordVersion.mockResolvedValueOnce(null);
    const rFallback = makeRes();
    await artifactHistoryHandler(
      { method: "POST", body: { projectId: "proj-1", versionId: "ase_v1", cardKey: "fox" } } as NextApiRequest,
      rFallback.res
    );
    expect(rFallback.get().statusCode).toBe(200);
    expect(rFallback.get().body).toEqual({
      ok: true,
      revertedSource: "besprited",
      versionId: "ase_v1",
      thumbnailUrl: "/thumb-v1.webp",
    });
  });

  test("reverts rev_ versions across Effect, Script, and full card (add/replace/409/404/400)", async () => {
    const baseProject = {
      id: "proj-1",
      headRevisionId: "r2",
      headRevision: {
        cardsMap: {
          "hero~1/a": {
            cardDesc: { name: "Hero Now", art: { particleHierarchyJson: '{"v":2}' } },
            scriptModule: { code: "new" },
          },
        },
      },
      revisions: [
        {
          id: "r1",
          revisionNumber: 1,
          cardsMap: {
            "hero~1/a": {
              cardDesc: { name: "Hero Old", art: { particleHierarchyJson: '{"v":1}' } },
              scriptModule: { code: "old" },
            },
            deleted_card: {
              cardDesc: { name: "Deleted Card" },
            },
          },
        },
      ],
    };

    mockGqlClient.getProject.mockResolvedValue(baseProject);

    // Missing revision -> 404
    const rNoRev = makeRes();
    await artifactHistoryHandler(
      { method: "POST", body: { projectId: "proj-1", versionId: "rev_missing", cardKey: "hero~1/a" } } as NextApiRequest,
      rNoRev.res
    );
    expect(rNoRev.get().statusCode).toBe(404);

    // Missing card in revision -> 400
    const rNoCard = makeRes();
    await artifactHistoryHandler(
      { method: "POST", body: { projectId: "proj-1", versionId: "rev_r1", cardKey: "absent" } } as NextApiRequest,
      rNoCard.res
    );
    expect(rNoCard.get().statusCode).toBe(400);

    // Revert Effect only (merges particleHierarchyJson, escapes JSON pointer)
    mockGqlClient.commitProjectPatch.mockResolvedValueOnce({
      ok: true,
      revision: { id: "r3", revisionNumber: 3 },
    });
    const rEffect = makeRes();
    await artifactHistoryHandler(
      {
        method: "POST",
        body: { projectId: "proj-1", versionId: "rev_r1", cardKey: "hero~1/a", kind: "Effect" },
      } as NextApiRequest,
      rEffect.res
    );
    expect(rEffect.get().statusCode).toBe(200);
    expect(rEffect.get().body).toEqual({
      ok: true,
      revertedSource: "revision",
      revisionId: "r3",
      revisionNumber: 3,
    });
    expect(mockGqlClient.commitProjectPatch).toHaveBeenCalledWith(
      expect.objectContaining({
        patches: [
          expect.objectContaining({
            op: "replace",
            path: "/cards_map/hero~01~1a",
            value: expect.objectContaining({
              cardDesc: expect.objectContaining({
                name: "Hero Now",
                art: { particleHierarchyJson: '{"v":1}' },
              }),
              scriptModule: { code: "new" },
            }),
          }),
        ],
      })
    );

    // Revert Script only
    mockGqlClient.commitProjectPatch.mockResolvedValueOnce({
      ok: true,
      revision: { id: "r4", revisionNumber: 4 },
    });
    const rScript = makeRes();
    await artifactHistoryHandler(
      {
        method: "POST",
        body: { projectId: "proj-1", versionId: "rev_r1", cardKey: "hero~1/a", kind: "Script" },
      } as NextApiRequest,
      rScript.res
    );
    expect(rScript.get().statusCode).toBe(200);
    expect(mockGqlClient.commitProjectPatch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        patches: [
          expect.objectContaining({
            value: expect.objectContaining({
              cardDesc: expect.objectContaining({ name: "Hero Now" }),
              scriptModule: { code: "old" },
            }),
          }),
        ],
      })
    );

    // Revert deleted card -> uses op: "add" and handles 409 conflict
    mockGqlClient.commitProjectPatch.mockResolvedValueOnce({ ok: false });
    const rConflict = makeRes();
    await artifactHistoryHandler(
      {
        method: "POST",
        body: { projectId: "proj-1", versionId: "rev_r1", cardKey: "deleted_card" },
      } as NextApiRequest,
      rConflict.res
    );
    expect(rConflict.get().statusCode).toBe(409);
    expect(rConflict.get().body).toEqual({ error: "Project changed concurrently; try again." });
    expect(mockGqlClient.commitProjectPatch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        patches: [expect.objectContaining({ op: "add", path: "/cards_map/deleted_card" })],
      })
    );
  });

  test("returns 400 for unsupported versionId prefixes", async () => {
    mockGqlClient.getProject.mockResolvedValueOnce({ id: "proj-1", headRevision: { cardsMap: {} } });
    const r = makeRes();
    await artifactHistoryHandler(
      { method: "POST", body: { projectId: "proj-1", versionId: "other_123" } } as NextApiRequest,
      r.res
    );
    expect(r.get().statusCode).toBe(400);
    expect(r.get().body).toEqual({ error: "Unsupported version identifier." });
  });
});
