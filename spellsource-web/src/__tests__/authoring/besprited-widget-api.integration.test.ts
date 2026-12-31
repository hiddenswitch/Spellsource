/** @jest-environment node */
import { graphql } from "graphql";
import type { NextApiRequest, NextApiResponse } from "next";
import bespritedWidgetHandler from "../../pages/api/authoring/besprited-widget";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";
import { getSessionDirect } from "../../pages/api/auth/[...nextauth]";
import { ensureBespritedWsUpgradeAttached } from "../../server/authoring/besprited-ws-proxy";
import {
  isValidWidgetSessionId,
  readOwnedBespritedWidgetGrant,
} from "../../server/authoring/besprited-widget-grants";
import { exchangeKeycloakAccessToken } from "../../server/keycloak-token-exchange";
import {
  buildZoomedSpritePng,
  listBespritedArtifactVersions,
  readBespritedArtifactVersionBytes,
  recordBespritedArtifactVersion,
} from "../../server/authoring/besprited-diff-webp";
import {
  buildAsepriteFromPngBytes,
  callSandboxBespritedMcp,
  connectAndSealSandboxBespritedWidget,
  readSandboxAsepriteBytes,
} from "../../server/authoring/sandbox-besprited-client";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { resolveProjectArt } from "../../server/authoring/project-art";
import { privateArtBytes, storePrivateArt } from "../../server/authoring/art-proposals";
import {
  readContentAddressedArt,
  storeContentAddressedArt,
  storeContentAddressedAseprite,
} from "../../lib/s3-storage";
import { compositeFrameToRgba, readAsepriteDocument } from "../../lib/aseprite-codec";
import { recordFailure } from "../../server/telemetry/tracing";

jest.mock("../../pages/api/auth/[...nextauth]", () => ({
  getSessionDirect: jest.fn(),
}));

jest.mock("../../server/authoring/besprited-ws-proxy", () => ({
  ensureBespritedWsUpgradeAttached: jest.fn(),
}));

jest.mock("../../server/authoring/besprited-widget-grants", () => ({
  isValidWidgetSessionId: jest.fn((id: string) => /^[a-z0-9_-]{8,64}$/i.test(id)),
  readOwnedBespritedWidgetGrant: jest.fn(),
}));

jest.mock("../../server/keycloak-token-exchange", () => ({
  exchangeKeycloakAccessToken: jest.fn(),
}));

jest.mock("../../server/authoring/besprited-diff-webp", () => ({
  buildZoomedSpritePng: jest.fn(),
  humanizeArtifactTitle: jest.fn((s: string) => `Human:${s}`),
  listBespritedArtifactVersions: jest.fn(),
  readBespritedArtifactVersionBytes: jest.fn(),
  recordBespritedArtifactVersion: jest.fn(),
}));

jest.mock("../../server/authoring/k8s-sandbox-client", () => ({
  KubernetesAuthoringSandboxClient: jest.fn().mockImplementation((cfg) => ({ cfg })),
}));

jest.mock("../../server/authoring/sandbox-besprited-client", () => ({
  buildAsepriteFromPngBytes: jest.fn(),
  callSandboxBespritedMcp: jest.fn(),
  connectAndSealSandboxBespritedWidget: jest.fn(),
  readSandboxAsepriteBytes: jest.fn(),
  toSandboxWorkspaceAsepritePath: jest.fn((p: string) => ({
    artifactName: p.replace(/^.*\//, ""),
    workspacePath: `/workspace/artifacts/${p.replace(/^.*\//, "")}`,
  })),
}));

jest.mock("../../server/authoring/project-art", () => ({
  resolveProjectArt: jest.fn(),
}));

jest.mock("../../server/authoring/art-proposals", () => ({
  privateArtBytes: jest.fn(),
  storePrivateArt: jest.fn(),
}));

jest.mock("../../lib/s3-storage", () => ({
  readContentAddressedArt: jest.fn(),
  storeContentAddressedArt: jest.fn(),
  storeContentAddressedAseprite: jest.fn(),
}));

jest.mock("../../lib/aseprite-codec", () => ({
  readAsepriteDocument: jest.fn(),
  compositeFrameToRgba: jest.fn(),
}));

jest.mock("../../server/telemetry/tracing", () => {
  const actual = jest.requireActual("../../server/telemetry/tracing");
  return {
    ...actual,
    recordFailure: jest.fn(),
  };
});

jest.mock("sharp", () =>
  jest.fn(() => ({
    png: jest.fn().mockReturnThis(),
    toBuffer: jest.fn().mockResolvedValue(Buffer.from("rendered-png")),
  }))
);

const mockGetSession = getSessionDirect as jest.Mock;
const mockEnsureWs = ensureBespritedWsUpgradeAttached as jest.Mock;
const mockIsValidSession = isValidWidgetSessionId as unknown as jest.Mock;
const mockExchangeToken = exchangeKeycloakAccessToken as jest.Mock;
const mockReadGrant = readOwnedBespritedWidgetGrant as jest.Mock;
const mockBuildZoomed = buildZoomedSpritePng as jest.Mock;
const mockListVersions = listBespritedArtifactVersions as jest.Mock;
const mockReadVersionBytes = readBespritedArtifactVersionBytes as jest.Mock;
const mockRecordVersion = recordBespritedArtifactVersion as jest.Mock;
const mockBuildAse = buildAsepriteFromPngBytes as jest.Mock;
const mockCallMcp = callSandboxBespritedMcp as jest.Mock;
const mockConnectSeal = connectAndSealSandboxBespritedWidget as jest.Mock;
const mockReadSandboxAse = readSandboxAsepriteBytes as jest.Mock;
const mockResolveProjectArt = resolveProjectArt as jest.Mock;
const mockPrivateArtBytes = privateArtBytes as jest.Mock;
const mockStorePrivateArt = storePrivateArt as jest.Mock;
const mockReadS3Art = readContentAddressedArt as jest.Mock;
const mockStoreArt = storeContentAddressedArt as jest.Mock;
const mockStoreAse = storeContentAddressedAseprite as jest.Mock;
const mockReadAseDoc = readAsepriteDocument as jest.Mock;
const mockCompositeRgba = compositeFrameToRgba as jest.Mock;
const mockRecordFailure = recordFailure as jest.Mock;

const getProjectSpy = jest.spyOn(AuthoringGraphQLDataClient.prototype, "getProject");
const listThreadsSpy = jest.spyOn(AuthoringGraphQLDataClient.prototype, "listChatThreads");
const commitPatchSpy = jest.spyOn(AuthoringGraphQLDataClient.prototype, "commitProjectPatch");

const VALID_SESSION = "widget_sess_1234";
const SHA64 = "b".repeat(64);
const BASE_GRANT = {
  widgetSessionId: VALID_SESSION,
  projectId: "proj-1",
  document: "doc-1",
  token: "grant-tok",
  name: "ember_fox.aseprite",
  filePath: "/workspace/artifacts/ember_fox.aseprite",
  cardKey: "ember_fox",
  readOnly: false,
};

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

function makeReq(overrides: Partial<NextApiRequest> = {}): NextApiRequest {
  return {
    method: "GET",
    query: {},
    body: undefined,
    socket: { server: { __mockServer: true } },
    ...overrides,
  } as unknown as NextApiRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetSession.mockResolvedValue({ token: { sub: "user-1", accessToken: "tok-1" } });
  mockIsValidSession.mockImplementation((id: string) => /^[a-z0-9_-]{8,64}$/i.test(id));
  mockExchangeToken.mockResolvedValue({
    accessToken: "kc.rs256.besprited.jwt",
    authorization: "Bearer kc.rs256.besprited.jwt",
    expires: Date.now() + 300_000,
  });
  mockReadAseDoc.mockReturnValue({ width: 16, height: 16, frames: [{ index: 0 }] });
  mockCompositeRgba.mockReturnValue(new Uint8Array(16 * 16 * 4));
  mockBuildZoomed.mockResolvedValue({ pngBytes: Buffer.from("zoom8x") });
});

describe("/api/authoring/besprited-widget auth, init, and method checks", () => {
  test("GET ?init=1 attaches WS upgrade handler without requiring authentication", async () => {
    const r = makeRes();
    await bespritedWidgetHandler(makeReq({ method: "GET", query: { init: "1" } }), r.res);
    expect(mockEnsureWs).toHaveBeenCalledWith({ __mockServer: true });
    expect(mockGetSession).not.toHaveBeenCalled();
    expect(r.get().headers["Cache-Control"]).toBe("private, no-store");
    expect(r.get().statusCode).toBe(200);
    expect(r.get().body).toEqual({ ok: true, upgradeAttached: true });
  });

  test("returns 401 when unauthenticated and 405 for unsupported methods", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const r401 = makeRes();
    await bespritedWidgetHandler(makeReq({ method: "GET", query: { session: VALID_SESSION } }), r401.res);
    expect(r401.get().statusCode).toBe(401);

    const r405 = makeRes();
    await bespritedWidgetHandler(makeReq({ method: "POST" }), r405.res);
    expect(r405.get().statusCode).toBe(405);
    expect(r405.get().headers["Allow"]).toBe("GET");
  });
});

describe("/api/authoring/besprited-widget GET", () => {
  test("rejects invalid widget session id with 400 and expired grant without projectId hint with 404", async () => {
    const r400 = makeRes();
    await bespritedWidgetHandler(makeReq({ query: { session: "../bad" } }), r400.res);
    expect(r400.get().statusCode).toBe(400);

    mockReadGrant.mockResolvedValueOnce(null);
    const r404 = makeRes();
    await bespritedWidgetHandler(makeReq({ query: { session: VALID_SESSION } }), r404.res);
    expect(r404.get().statusCode).toBe(404);
  });

  test("returns existing grant with 8x preview and tolerates optional preview failure", async () => {
    mockReadGrant.mockResolvedValueOnce(BASE_GRANT);
    mockReadSandboxAse.mockResolvedValueOnce(Buffer.from("ase-bytes"));
    const rWithPreview = makeRes();
    await bespritedWidgetHandler(makeReq({ query: { session: VALID_SESSION } }), rWithPreview.res);
    expect(rWithPreview.get().statusCode).toBe(200);
    expect(rWithPreview.get().body).toEqual({
      ok: true,
      preview8xDataUrl: `data:image/png;base64,${Buffer.from("zoom8x").toString("base64")}`,
      session: {
        widgetSessionId: VALID_SESSION,
        projectId: "proj-1",
        document: "doc-1",
        token: "grant-tok",
        name: "ember_fox.aseprite",
        filePath: "/workspace/artifacts/ember_fox.aseprite",
        cardKey: "ember_fox",
        readOnly: false,
        wsPath: `/api/authoring/besprited-ws?session=${VALID_SESSION}&access_token=kc.rs256.besprited.jwt`,
      },
    });
    expect(mockExchangeToken).toHaveBeenCalledWith("tok-1", "besprited", {
      serviceLabel: "Besprited workspace",
    });

    mockReadGrant.mockResolvedValueOnce({ ...BASE_GRANT, cardKey: undefined });
    mockReadSandboxAse.mockRejectedValueOnce(new Error("sandbox unavailable"));
    const rNoPreview = makeRes();
    await bespritedWidgetHandler(makeReq({ query: { session: VALID_SESSION } }), rNoPreview.res);
    expect(rNoPreview.get().statusCode).toBe(200);
    expect((rNoPreview.get().body as any).preview8xDataUrl).toBeUndefined();
    expect((rNoPreview.get().body as any).session.cardKey).toBeUndefined();
  });

  test("rehydrates expired or force-rehydrated grant from sandbox, version history, asepriteBase64, S3 art, and chat badges", async () => {
    const aseSeed = Buffer.from("ase-seed");

    // 1) Rehydrate from existing sandbox bytes (force rehydrate=1)
    getProjectSpy.mockResolvedValueOnce({ id: "proj-1" } as any);
    mockReadSandboxAse.mockResolvedValueOnce(aseSeed);
    mockCallMcp.mockResolvedValueOnce({});
    mockConnectSeal.mockResolvedValueOnce({});
    mockReadGrant.mockResolvedValueOnce(BASE_GRANT);

    const r1 = makeRes();
    await bespritedWidgetHandler(
      makeReq({
        query: { session: VALID_SESSION, rehydrate: "1", projectId: "proj-1", cardKey: "ember_fox", readOnly: "1" },
      }),
      r1.res
    );
    expect(r1.get().statusCode).toBe(200);
    expect(mockConnectSeal).toHaveBeenCalledWith(
      expect.objectContaining({ readOnly: true, preferredWidgetSessionId: VALID_SESSION })
    );

    // 2) Rehydrate from besprited version history
    mockReadGrant.mockResolvedValueOnce(null).mockResolvedValueOnce(BASE_GRANT);
    getProjectSpy.mockResolvedValueOnce({ id: "proj-1" } as any);
    mockReadSandboxAse.mockRejectedValueOnce(new Error("missing"));
    mockListVersions.mockResolvedValueOnce([{ asepriteUploadName: "v1.aseprite" }]);
    mockReadVersionBytes.mockResolvedValueOnce(aseSeed);
    mockCallMcp.mockResolvedValueOnce({});
    mockConnectSeal.mockResolvedValueOnce({});

    const r2 = makeRes();
    await bespritedWidgetHandler(
      makeReq({ query: { session: VALID_SESSION, projectId: "proj-1", filePath: "fox.aseprite" } }),
      r2.res
    );
    expect(r2.get().statusCode).toBe(200);

    // 3) Rehydrate from cardEntry.asepriteBase64
    mockReadGrant.mockResolvedValueOnce(null).mockResolvedValueOnce(BASE_GRANT);
    const projectWithBase64 = {
      id: "proj-1",
      headRevision: {
        cardsMap: {
          ember_fox: { asepriteBase64: aseSeed.toString("base64") },
        },
      },
    };
    getProjectSpy
      .mockResolvedValueOnce(projectWithBase64 as any)
      .mockResolvedValueOnce(projectWithBase64 as any);
    mockReadSandboxAse.mockResolvedValueOnce(undefined);
    mockListVersions.mockResolvedValueOnce([]);
    mockCallMcp.mockResolvedValueOnce({});
    mockConnectSeal.mockResolvedValueOnce({});

    const r3 = makeRes();
    await bespritedWidgetHandler(
      makeReq({ query: { session: VALID_SESSION, projectId: "proj-1", cardKey: "ember_fox" } }),
      r3.res
    );
    expect(r3.get().statusCode).toBe(200);

    // 4) Rehydrate from S3 content-addressed PNG fallback -> buildAsepriteFromPngBytes
    mockReadGrant.mockResolvedValueOnce(null).mockResolvedValueOnce(BASE_GRANT);
    const projectWithS3Art = {
      id: "proj-1",
      headRevision: {
        cardsMap: {
          ember_fox: {
            artHash: SHA64,
            cardDesc: { art: { sprite: { named: `/art/${SHA64}.png` } } },
          },
        },
      },
    };
    getProjectSpy
      .mockResolvedValueOnce(projectWithS3Art as any)
      .mockResolvedValueOnce(projectWithS3Art as any);
    mockReadSandboxAse.mockResolvedValueOnce(undefined);
    mockListVersions.mockResolvedValueOnce([]);
    mockResolveProjectArt.mockResolvedValueOnce(new Map([[SHA64, `/art/${SHA64}.png`]]));
    mockPrivateArtBytes.mockResolvedValueOnce(undefined);
    mockReadS3Art.mockResolvedValueOnce({ status: "ok", body: Buffer.from("s3-png") });
    mockBuildAse.mockResolvedValueOnce({ asepriteBytes: aseSeed });
    mockCallMcp.mockResolvedValueOnce({});
    mockConnectSeal.mockResolvedValueOnce({});

    const r4 = makeRes();
    await bespritedWidgetHandler(
      makeReq({ query: { session: VALID_SESSION, projectId: "proj-1", cardKey: "ember_fox" } }),
      r4.res
    );
    expect(r4.get().statusCode).toBe(200);
    expect(mockBuildAse).toHaveBeenCalledWith(Buffer.from("s3-png"), { layerPreset: "derek_yu" });

    // 5) Rehydrate from chat thread badge artUrl
    mockReadGrant.mockResolvedValueOnce(null).mockResolvedValueOnce(BASE_GRANT);
    const projectEmptyCard = { id: "proj-1", headRevision: { cardsMap: {} } };
    getProjectSpy
      .mockResolvedValueOnce(projectEmptyCard as any)
      .mockResolvedValueOnce(projectEmptyCard as any);
    mockReadSandboxAse.mockResolvedValueOnce(undefined);
    mockListVersions.mockResolvedValueOnce([]);
    listThreadsSpy.mockResolvedValueOnce([
      {
        generationContextJson: {
          badges: { b1: { cardKey: "ember_fox", artUrl: "/api/authoring/uploads?owner=u&name=x" } },
        },
      },
    ] as any);
    mockPrivateArtBytes.mockResolvedValueOnce(Buffer.from("badge-png"));
    mockBuildAse.mockResolvedValueOnce({ asepriteBytes: aseSeed });
    mockCallMcp.mockResolvedValueOnce({});
    mockConnectSeal.mockResolvedValueOnce({});
    mockBuildZoomed.mockRejectedValueOnce(new Error("preview fail"));

    const r5 = makeRes();
    await bespritedWidgetHandler(
      makeReq({ query: { session: VALID_SESSION, projectId: "proj-1", cardKey: "ember_fox" } }),
      r5.res
    );
    expect(r5.get().statusCode).toBe(200);

    // 6) Rehydration fails when no seed exists -> 404
    mockReadGrant.mockResolvedValueOnce(null);
    getProjectSpy
      .mockResolvedValueOnce(projectEmptyCard as any)
      .mockResolvedValueOnce(projectEmptyCard as any);
    mockReadSandboxAse.mockResolvedValueOnce(undefined);
    mockListVersions.mockResolvedValueOnce([]);
    listThreadsSpy.mockResolvedValueOnce([]);

    const r6 = makeRes();
    await bespritedWidgetHandler(
      makeReq({ query: { session: VALID_SESSION, projectId: "proj-1", cardKey: "ember_fox" } }),
      r6.res
    );
    expect(r6.get().statusCode).toBe(404);
  });
});

const SAVE_BESPRITED_MUTATION = `
  mutation SaveAuthoringBespritedWidget($session: String!, $action: String, $cardKey: String, $revision: Int) {
    saveAuthoringBespritedWidget(session: $session, action: $action, cardKey: $cardKey, revision: $revision) {
      resultJson
    }
  }
`;

async function callSaveBespritedGql(
  variables: { session: string; action?: string; cardKey?: string; revision?: number },
  auth = { userSub: "user-1", accessToken: "tok-1", isGuest: false }
) {
  const schema = createAuthoringAgentGraphQLSchema();
  return graphql({
    schema,
    source: SAVE_BESPRITED_MUTATION,
    variableValues: variables,
    contextValue: { auth },
  });
}

describe("saveAuthoringBespritedWidget GraphQL mutation", () => {
  test("validates widget session ID, guest rejection, and grant availability", async () => {
    const rGuest = await callSaveBespritedGql(
      { session: VALID_SESSION, action: "user_save" },
      { userSub: "guest-1", accessToken: "guest-tok", isGuest: true }
    );
    expect(rGuest.errors?.[0]?.message).toMatch(/FORBIDDEN/i);

    const rBadSess = await callSaveBespritedGql({ session: "../bad" });
    expect(rBadSess.errors?.[0]?.message).toMatch(/Invalid widget session identifier/i);

    mockReadGrant.mockResolvedValueOnce(null);
    const rNoGrant = await callSaveBespritedGql({ session: VALID_SESSION, action: "user_save" });
    expect(rNoGrant.errors?.[0]?.message).toMatch(/NOT_FOUND/i);
  });

  test("user_save saves sandbox sprite, records version, and stores private preview for writable grant", async () => {
    mockReadGrant.mockResolvedValueOnce({ ...BASE_GRANT, readOnly: false });
    mockCallMcp.mockResolvedValueOnce({});
    mockReadSandboxAse.mockResolvedValueOnce(Buffer.from("ase-bytes"));
    mockRecordVersion.mockResolvedValueOnce({ versionId: "ase_v9" });
    mockStorePrivateArt.mockResolvedValueOnce({
      artUrl: "/api/authoring/uploads?owner=user-1&name=edited.png",
      sha256: SHA64,
    });
    getProjectSpy.mockResolvedValueOnce(null);

    const r = await callSaveBespritedGql({
      session: VALID_SESSION,
      action: "user_save",
      revision: 4,
    });
    expect(r.errors).toBeUndefined();
    expect(mockCallMcp).toHaveBeenCalled();
    const parsed = JSON.parse(
      (r.data as { saveAuthoringBespritedWidget: { resultJson: string } })
        .saveAuthoringBespritedWidget.resultJson
    );
    expect(parsed).toEqual({
      ok: true,
      artifactTitle: "Human:ember_fox",
      name: "ember_fox.aseprite",
      filePath: "/workspace/artifacts/ember_fox.aseprite",
      cardKey: "ember_fox",
      artUrl: "/api/authoring/uploads?owner=user-1&name=edited.png",
      sha256: SHA64,
      frameCount: 1,
      revision: 4,
      versionId: "ase_v9",
    });
  });

  test("denies user_save and publish_to_card with FORBIDDEN when widget grant is readOnly", async () => {
    mockReadGrant.mockResolvedValueOnce({ ...BASE_GRANT, readOnly: true });
    const rSave = await callSaveBespritedGql({
      session: VALID_SESSION,
      action: "user_save",
      revision: 4,
    });
    expect(rSave.errors?.[0]?.message).toBe(
      "FORBIDDEN: Read-only Besprited sessions cannot save or assign artwork."
    );
    expect(mockCallMcp).not.toHaveBeenCalled();
    expect(mockRecordVersion).not.toHaveBeenCalled();
    expect(mockStorePrivateArt).not.toHaveBeenCalled();

    mockReadGrant.mockResolvedValueOnce({ ...BASE_GRANT, readOnly: true });
    const rPublish = await callSaveBespritedGql({
      session: VALID_SESSION,
      action: "publish_to_card",
    });
    expect(rPublish.errors?.[0]?.message).toMatch(/FORBIDDEN/i);
    expect(commitPatchSpy).not.toHaveBeenCalled();
  });

  test("publish_to_card validates targetCardKey, project/card existence, and CONFLICT revision error", async () => {
    mockReadSandboxAse.mockResolvedValue(Buffer.from("ase-bytes"));
    mockRecordVersion.mockResolvedValue({ versionId: "ase_v1" });
    mockCallMcp.mockResolvedValue({});
    mockStoreArt.mockResolvedValue({ artUrl: `/art/${SHA64}.png`, sha256: SHA64 });

    mockReadGrant.mockResolvedValueOnce({ ...BASE_GRANT, cardKey: "active" });
    const rActive = await callSaveBespritedGql({
      session: VALID_SESSION,
      action: "publish_to_card",
    });
    expect(rActive.errors?.[0]?.message).toMatch(/Choose a target cardKey/i);

    mockReadGrant.mockResolvedValueOnce(BASE_GRANT);
    getProjectSpy.mockResolvedValueOnce(null);
    const rNoProj = await callSaveBespritedGql({ session: VALID_SESSION });
    expect(rNoProj.errors?.[0]?.message).toMatch(/Project unavailable/i);

    mockReadGrant.mockResolvedValueOnce(BASE_GRANT);
    getProjectSpy.mockResolvedValueOnce({
      id: "proj-1",
      headRevisionId: "r1",
      headRevision: { cardsMap: {} },
    } as any);
    const rNoCard = await callSaveBespritedGql({
      session: VALID_SESSION,
      cardKey: "unknown_card",
    });
    expect(rNoCard.errors?.[0]?.message).toBe("Unknown project card: unknown_card");

    mockReadGrant.mockResolvedValueOnce(BASE_GRANT);
    getProjectSpy.mockResolvedValueOnce({
      id: "proj-1",
      headRevisionId: "r1",
      headRevision: { cardsMap: { ember_fox: { cardDesc: { name: "Ember Fox", art: {} } } } },
    } as any);
    commitPatchSpy.mockResolvedValueOnce({ ok: false } as any);
    const r409 = await callSaveBespritedGql({ session: VALID_SESSION });
    expect(r409.errors?.[0]?.message).toMatch(/CONFLICT/i);
  });

  test("publish_to_card commits static PNG and animated Aseprite sprites and records failure on unexpected error", async () => {
    const aseBytes = Buffer.from("ase-multi");
    mockReadSandboxAse.mockResolvedValue(aseBytes);
    mockRecordVersion.mockResolvedValue({ versionId: "ase_v2" });
    mockCallMcp.mockResolvedValue({});
    mockStoreArt.mockResolvedValue({ artUrl: `/art/${SHA64}.png`, sha256: SHA64 });
    mockStoreAse.mockResolvedValue({
      artUrl: `/art/${"c".repeat(64)}.aseprite`,
      sha256: "c".repeat(64),
    });

    mockReadGrant.mockResolvedValueOnce(BASE_GRANT);
    getProjectSpy
      .mockResolvedValueOnce({
        id: "proj-1",
        headRevisionId: "r1",
        headRevision: { cardsMap: { "fox~1/a": { cardDesc: { name: "Ember Fox", art: {} } } } },
      } as any)
      .mockResolvedValueOnce(null);
    commitPatchSpy.mockResolvedValueOnce({ ok: true, revision: { id: "r2" } } as any);

    const rStatic = await callSaveBespritedGql({
      session: VALID_SESSION,
      cardKey: "fox~1/a",
    });
    expect(rStatic.errors).toBeUndefined();
    expect(
      JSON.parse(
        (rStatic.data as { saveAuthoringBespritedWidget: { resultJson: string } })
          .saveAuthoringBespritedWidget.resultJson
      )
    ).toEqual({
      ok: true,
      cardKey: "fox~1/a",
      sha256: SHA64,
      artUrl: `/art/${SHA64}.png`,
      previewUrl: `/art/${SHA64}.png`,
      animated: false,
      revisionId: "r2",
    });
    expect(mockStoreAse).not.toHaveBeenCalled();
    expect(commitPatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        patches: [expect.objectContaining({ path: "/cards_map/fox~01~1a" })],
      })
    );

    mockReadGrant.mockResolvedValueOnce(BASE_GRANT);
    mockReadAseDoc.mockReturnValueOnce({
      width: 16,
      height: 16,
      frames: [{ index: 0 }, { index: 1 }],
    });
    getProjectSpy
      .mockResolvedValueOnce({
        id: "proj-1",
        headRevisionId: "r2",
        headRevision: { cardsMap: { ember_fox: { cardDesc: { name: "Ember Fox", art: {} } } } },
      } as any)
      .mockResolvedValueOnce(null);
    commitPatchSpy.mockResolvedValueOnce({ ok: true, revision: { id: "r3" } } as any);

    const rAnim = await callSaveBespritedGql({ session: VALID_SESSION });
    expect(rAnim.errors).toBeUndefined();
    expect(
      JSON.parse(
        (rAnim.data as { saveAuthoringBespritedWidget: { resultJson: string } })
          .saveAuthoringBespritedWidget.resultJson
      )
    ).toEqual({
      ok: true,
      cardKey: "ember_fox",
      sha256: "c".repeat(64),
      artUrl: `/art/${"c".repeat(64)}.aseprite`,
      previewUrl: `/art/${SHA64}.png`,
      animated: true,
      revisionId: "r3",
    });
    expect(mockStoreAse).toHaveBeenCalledWith(aseBytes);

    mockReadGrant.mockResolvedValueOnce(BASE_GRANT);
    const boom = new Error("sandbox crash");
    mockReadSandboxAse.mockRejectedValueOnce(boom);
    const r500 = await callSaveBespritedGql({ session: VALID_SESSION });
    expect(r500.errors?.[0]?.message).toBe("sandbox crash");
    expect(mockRecordFailure).toHaveBeenCalledWith(boom);
  });
});
