/** @jest-environment node */
import { graphql } from "graphql";
import {
  executeRevertAuthoringArtifactVersion,
  queryAuthoringArtifactHistory,
} from "../../server/authoring/artifacts-service";
import {
  listBespritedArtifactVersions,
  readBespritedArtifactVersionBytes,
  recordBespritedArtifactVersion,
} from "../../server/authoring/besprited-diff-webp";
import type { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";
import {
  callSandboxBespritedMcp,
  toSandboxWorkspaceAsepritePath,
} from "../../server/authoring/sandbox-besprited-client";
import { userUploadStore } from "../../server/authoring/user-files";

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

const mockListVersions = listBespritedArtifactVersions as jest.Mock;
const mockReadVersionBytes = readBespritedArtifactVersionBytes as jest.Mock;
const mockRecordVersion = recordBespritedArtifactVersion as jest.Mock;
const mockCallMcp = callSandboxBespritedMcp as jest.Mock;
const mockToSandboxPath = toSandboxWorkspaceAsepritePath as jest.Mock;
const mockUserUploadStore = userUploadStore as jest.Mock;

const SHA1 = "1".repeat(64);
const SHA2 = "2".repeat(64);
const AUTH = { userSub: "user-1", accessToken: "tok-1", isGuest: false };

let mockGqlClient: { getProject: jest.Mock; commitProjectPatch: jest.Mock };
let mockStore: { putNamedArtifact: jest.Mock; close: jest.Mock };

beforeEach(() => {
  jest.clearAllMocks();
  mockGqlClient = {
    getProject: jest.fn(),
    commitProjectPatch: jest.fn(),
  };
  mockStore = {
    putNamedArtifact: jest.fn().mockResolvedValue(undefined),
    close: jest.fn(),
  };
  mockUserUploadStore.mockReturnValue(mockStore);
});

describe("authoringArtifactHistory GraphQL query", () => {
  test("rejects unauthenticated GraphQL queries", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    const res = await graphql({
      schema,
      source:
        'query { authoringArtifactHistory(projectId: "proj-1") { id source title summary createdAt isCurrent } }',
      contextValue: { auth: null },
    });
    expect(res.errors?.[0]?.message).toMatch(/UNAUTHENTICATED/i);
  });

  test("rejects missing projectId and missing project", async () => {
    await expect(
      queryAuthoringArtifactHistory({
        auth: AUTH,
        projectId: "",
        gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
      })
    ).rejects.toThrow("projectId is required.");

    mockGqlClient.getProject.mockResolvedValueOnce(null);
    await expect(
      queryAuthoringArtifactHistory({
        auth: AUTH,
        projectId: "proj-missing",
        gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
      })
    ).rejects.toThrow("Project not found.");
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

    const versions = await queryAuthoringArtifactHistory({
      auth: AUTH,
      projectId: "proj-1",
      cardKey: "ember_fox",
      kind: "Artwork",
      gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
    });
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

    const effectVersions = await queryAuthoringArtifactHistory({
      auth: AUTH,
      projectId: "proj-1",
      cardKey: "spark",
      kind: "Effect",
      gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
    });
    expect(mockListVersions).not.toHaveBeenCalled();
    expect(effectVersions).toEqual([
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
    const scriptVersions = await queryAuthoringArtifactHistory({
      auth: AUTH,
      projectId: "proj-1",
      cardKey: "spark",
      kind: "Script",
      gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
    });
    expect(scriptVersions).toHaveLength(2);
    expect(scriptVersions[0]).toMatchObject({ id: "rev_r2", thumbnailUrl: undefined, isCurrent: true });
    expect(scriptVersions[1]).toMatchObject({ id: "rev_r1", thumbnailUrl: undefined, isCurrent: false });
  });
});

describe("revertAuthoringArtifactVersion GraphQL mutation", () => {
  test("validates input and project existence", async () => {
    await expect(
      executeRevertAuthoringArtifactVersion({
        auth: AUTH,
        projectId: "",
        versionId: "ase_1",
        gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
      })
    ).rejects.toThrow("Invalid artifact revert request.");

    mockGqlClient.getProject.mockResolvedValueOnce(null);
    await expect(
      executeRevertAuthoringArtifactVersion({
        auth: AUTH,
        projectId: "proj-1",
        versionId: "ase_1",
        gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
      })
    ).rejects.toThrow("Project not found.");
  });

  test("reverts besprited ase_ version, handles missing version/bytes, and tolerates MCP error", async () => {
    mockGqlClient.getProject.mockResolvedValue({ id: "proj-1", headRevision: { cardsMap: {} } });

    mockListVersions.mockResolvedValueOnce([]);
    await expect(
      executeRevertAuthoringArtifactVersion({
        auth: AUTH,
        projectId: "proj-1",
        versionId: "ase_missing",
        cardKey: "fox",
        gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
      })
    ).rejects.toThrow("Sprite version not found.");

    const targetVer = {
      versionId: "ase_v1",
      title: "Ember Fox",
      createdAt: "2026-01-01T12:00:00Z",
      asepriteUploadName: "fox-v1.aseprite",
      thumbnailUrl: "/thumb-v1.webp",
    };
    mockListVersions.mockResolvedValueOnce([targetVer]);
    mockReadVersionBytes.mockResolvedValueOnce(null);
    await expect(
      executeRevertAuthoringArtifactVersion({
        auth: AUTH,
        projectId: "proj-1",
        versionId: "ase_v1",
        gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
      })
    ).rejects.toThrow("Stored sprite bytes unavailable.");

    const bytes = Buffer.from("ASEF-bytes");
    mockListVersions.mockResolvedValueOnce([targetVer]);
    mockReadVersionBytes.mockResolvedValueOnce(bytes);
    mockCallMcp.mockRejectedValueOnce(new Error("sandbox offline"));
    mockRecordVersion.mockResolvedValueOnce({
      versionId: "ase_v3",
      thumbnailUrl: "/thumb-v3.webp",
    });

    const rOk = await executeRevertAuthoringArtifactVersion({
      auth: AUTH,
      projectId: "proj-1",
      versionId: "ase_v1",
      filePath: "/workspace/artifacts/fox.aseprite",
      gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
    });
    expect(rOk).toMatchObject({
      revertedSource: "besprited",
      versionId: "ase_v3",
      thumbnailUrl: "/thumb-v3.webp",
    });
    expect(mockToSandboxPath).toHaveBeenCalledWith("/workspace/artifacts/fox.aseprite");
    expect(mockStore.putNamedArtifact).toHaveBeenCalledWith(
      "fox.aseprite",
      bytes,
      "application/octet-stream"
    );
    expect(mockStore.close).toHaveBeenCalledTimes(1);

    mockListVersions.mockResolvedValueOnce([targetVer]);
    mockReadVersionBytes.mockResolvedValueOnce(bytes);
    mockCallMcp.mockResolvedValueOnce({ ok: true });
    mockRecordVersion.mockResolvedValueOnce(null);
    const rFallback = await executeRevertAuthoringArtifactVersion({
      auth: AUTH,
      projectId: "proj-1",
      versionId: "ase_v1",
      cardKey: "fox",
      gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
    });
    expect(rFallback).toMatchObject({
      revertedSource: "besprited",
      versionId: "ase_v1",
      thumbnailUrl: "/thumb-v1.webp",
    });
  });

  test("reverts rev_ versions across Effect, Script, and full card (add/replace/conflict/missing)", async () => {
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

    await expect(
      executeRevertAuthoringArtifactVersion({
        auth: AUTH,
        projectId: "proj-1",
        versionId: "rev_missing",
        cardKey: "hero~1/a",
        gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
      })
    ).rejects.toThrow("Project revision not found.");

    await expect(
      executeRevertAuthoringArtifactVersion({
        auth: AUTH,
        projectId: "proj-1",
        versionId: "rev_r1",
        cardKey: "absent",
        gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
      })
    ).rejects.toThrow("Card not present in the selected revision.");

    mockGqlClient.commitProjectPatch.mockResolvedValueOnce({
      ok: true,
      revision: { id: "r3", revisionNumber: 3 },
    });
    const rEffect = await executeRevertAuthoringArtifactVersion({
      auth: AUTH,
      projectId: "proj-1",
      versionId: "rev_r1",
      cardKey: "hero~1/a",
      kind: "Effect",
      gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
    });
    expect(rEffect).toMatchObject({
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

    mockGqlClient.commitProjectPatch.mockResolvedValueOnce({
      ok: true,
      revision: { id: "r4", revisionNumber: 4 },
    });
    await executeRevertAuthoringArtifactVersion({
      auth: AUTH,
      projectId: "proj-1",
      versionId: "rev_r1",
      cardKey: "hero~1/a",
      kind: "Script",
      gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
    });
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

    mockGqlClient.commitProjectPatch.mockResolvedValueOnce({ ok: false });
    await expect(
      executeRevertAuthoringArtifactVersion({
        auth: AUTH,
        projectId: "proj-1",
        versionId: "rev_r1",
        cardKey: "deleted_card",
        gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
      })
    ).rejects.toThrow("Project changed concurrently; try again.");
    expect(mockGqlClient.commitProjectPatch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        patches: [expect.objectContaining({ op: "add", path: "/cards_map/deleted_card" })],
      })
    );
  });

  test("rejects unsupported versionId prefixes", async () => {
    mockGqlClient.getProject.mockResolvedValueOnce({ id: "proj-1", headRevision: { cardsMap: {} } });
    await expect(
      executeRevertAuthoringArtifactVersion({
        auth: AUTH,
        projectId: "proj-1",
        versionId: "other_123",
        gqlClient: mockGqlClient as unknown as AuthoringGraphQLDataClient,
      })
    ).rejects.toThrow("Unsupported version identifier.");
  });
});
