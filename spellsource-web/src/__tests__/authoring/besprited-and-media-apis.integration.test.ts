/** @jest-environment node */
import type { NextApiRequest, NextApiResponse } from "next";
import bespritedHandler from "../../pages/api/authoring/besprited";
import uploadsHandler from "../../pages/api/authoring/uploads";
import cardImageHandler from "../../pages/api/authoring/card-image";
import { requireAuthoringApiAuth } from "../../server/authoring/request-auth";
import {
  answerEditor,
  closeEditor,
  openEditor,
  pollEditor,
} from "../../server/authoring/besprited-session";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { userUploadStore, UserFilesError } from "../../server/authoring/user-files";
import { PreviewInputError, renderCardImage } from "../../server/card-image";
import { recordFailure } from "../../server/telemetry/tracing";
import getRawBody from "raw-body";

jest.mock("../../server/authoring/request-auth", () => ({
  requireAuthoringApiAuth: jest.fn(),
}));

jest.mock("../../server/authoring/besprited-session", () => ({
  openEditor: jest.fn(),
  closeEditor: jest.fn(),
  answerEditor: jest.fn(),
  pollEditor: jest.fn(),
}));

jest.mock("../../server/authoring/user-files", () => {
  const actual = jest.requireActual("../../server/authoring/user-files");
  return {
    UserFilesError: actual.UserFilesError,
    userUploadStore: jest.fn(),
  };
});

jest.mock("../../server/card-image", () => {
  class PreviewInputError extends Error {}
  return {
    PreviewInputError,
    renderCardImage: jest.fn(),
  };
});

jest.mock("../../server/telemetry/tracing", () => ({
  recordFailure: jest.fn(),
}));

jest.mock("raw-body", () => jest.fn());

const mockAuth = requireAuthoringApiAuth as jest.Mock;
const mockOpenEditor = openEditor as jest.Mock;
const mockCloseEditor = closeEditor as jest.Mock;
const mockAnswerEditor = answerEditor as jest.Mock;
const mockPollEditor = pollEditor as jest.Mock;
const mockUserUploadStore = userUploadStore as jest.Mock;
const mockRenderCardImage = renderCardImage as jest.Mock;
const mockRecordFailure = recordFailure as jest.Mock;
const mockGetRawBody = getRawBody as unknown as jest.Mock;
const getProjectSpy = jest.spyOn(AuthoringGraphQLDataClient.prototype, "getProject");

const PROJECT_UUID = "11111111-1111-4111-8111-111111111111";
const SESSION_UUID = "22222222-2222-4222-8222-222222222222";
const OP_UUID = "33333333-3333-4333-8333-333333333333";
const USER_UUID = "44444444-4444-4444-8444-444444444444";
const SHA64 = "a".repeat(64);
const VALID_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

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
    send: jest.fn((payload: unknown) => {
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

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.mockResolvedValue({ userSub: USER_UUID, accessToken: "tok-1" });
});

describe("/api/authoring/besprited integration", () => {
  test("sets private no-store cache header and stops when auth fails", async () => {
    mockAuth.mockImplementationOnce(async (_req: NextApiRequest, res: NextApiResponse) => {
      res.status(401).json({ error: "Authentication required" });
      return null;
    });
    const r = makeRes();
    await bespritedHandler({ method: "POST", body: {} } as NextApiRequest, r.res);
    expect(r.get().headers["Cache-Control"]).toBe("private, no-store");
    expect(r.get().statusCode).toBe(401);
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), r.res, { allowedMethods: ["POST"] });
  });

  test("rejects malformed editor payloads with 400", async () => {
    const cases = [
      { kind: "unknown" },
      { kind: "open", project: "not-a-uuid", asset: SHA64 },
      { kind: "open", project: PROJECT_UUID, asset: "short-hash" },
      {
        kind: "reply",
        project: PROJECT_UUID,
        session: SESSION_UUID,
        id: OP_UUID,
        reply: { png: "not-a-png-header" + "A".repeat(40) },
      },
    ];
    for (const body of cases) {
      const r = makeRes();
      await bespritedHandler({ method: "POST", body } as NextApiRequest, r.res);
      expect(r.get().statusCode).toBe(400);
      expect(r.get().body).toEqual({ error: "Invalid editor request." });
    }
  });

  test("open returns 404 when project is missing and 200 with session when found", async () => {
    getProjectSpy.mockResolvedValueOnce(null);
    const r404 = makeRes();
    await bespritedHandler(
      {
        method: "POST",
        body: { kind: "open", project: PROJECT_UUID, asset: SHA64, card: "ember_fox" },
      } as NextApiRequest,
      r404.res
    );
    expect(r404.get().statusCode).toBe(404);
    expect(mockOpenEditor).not.toHaveBeenCalled();

    getProjectSpy.mockResolvedValueOnce({ id: PROJECT_UUID } as any);
    mockOpenEditor.mockResolvedValueOnce(SESSION_UUID);
    const r200 = makeRes();
    await bespritedHandler(
      {
        method: "POST",
        body: { kind: "open", project: PROJECT_UUID, asset: SHA64 },
      } as NextApiRequest,
      r200.res
    );
    expect(r200.get().statusCode).toBe(200);
    expect(r200.get().body).toEqual({ session: SESSION_UUID });
  });

  test("close returns 204 and calls closeEditor", async () => {
    mockCloseEditor.mockResolvedValueOnce(undefined);
    const r = makeRes();
    await bespritedHandler(
      {
        method: "POST",
        body: { kind: "close", project: PROJECT_UUID, session: SESSION_UUID },
      } as NextApiRequest,
      r.res
    );
    expect(r.get().statusCode).toBe(204);
    expect(mockCloseEditor).toHaveBeenCalledWith(USER_UUID, PROJECT_UUID, SESSION_UUID);
  });

  test("reply returns 200 on accepted PNG or error reply and 409 on conflict", async () => {
    mockAnswerEditor.mockResolvedValueOnce(true);
    const r200 = makeRes();
    await bespritedHandler(
      {
        method: "POST",
        body: {
          kind: "reply",
          project: PROJECT_UUID,
          session: SESSION_UUID,
          id: OP_UUID,
          reply: { png: VALID_PNG_B64, revision: 3 },
        },
      } as NextApiRequest,
      r200.res
    );
    expect(r200.get().statusCode).toBe(200);

    mockAnswerEditor.mockResolvedValueOnce(false);
    const r409 = makeRes();
    await bespritedHandler(
      {
        method: "POST",
        body: {
          kind: "reply",
          project: PROJECT_UUID,
          session: SESSION_UUID,
          id: OP_UUID,
          reply: { error: "Canvas locked" },
        },
      } as NextApiRequest,
      r409.res
    );
    expect(r409.get().statusCode).toBe(409);
  });

  test("poll returns 410 when session expired and 200 with command when active", async () => {
    mockPollEditor.mockResolvedValueOnce(undefined);
    const r410 = makeRes();
    await bespritedHandler(
      {
        method: "POST",
        body: { kind: "poll", project: PROJECT_UUID, session: SESSION_UUID },
      } as NextApiRequest,
      r410.res
    );
    expect(r410.get().statusCode).toBe(410);

    const cmd = { id: OP_UUID, action: "inspect" };
    mockPollEditor.mockResolvedValueOnce(cmd);
    const r200 = makeRes();
    await bespritedHandler(
      {
        method: "POST",
        body: { kind: "poll", project: PROJECT_UUID, session: SESSION_UUID },
      } as NextApiRequest,
      r200.res
    );
    expect(r200.get().statusCode).toBe(200);
    expect(r200.get().body).toEqual({ command: cmd });
  });
});

describe("/api/authoring/uploads integration", () => {
  let mockStore: {
    put: jest.Mock;
    getArtifact: jest.Mock;
    getByHash: jest.Mock;
    get: jest.Mock;
    close: jest.Mock;
  };

  beforeEach(() => {
    mockStore = {
      put: jest.fn(),
      getArtifact: jest.fn(),
      getByHash: jest.fn(),
      get: jest.fn(),
      close: jest.fn(),
    };
    mockUserUploadStore.mockReturnValue(mockStore);
  });

  test("stops early when auth fails", async () => {
    mockAuth.mockImplementationOnce(async (_req: NextApiRequest, res: NextApiResponse) => {
      res.status(401).json({ error: "Authentication required" });
      return null;
    });
    const r = makeRes();
    await uploadsHandler({ method: "GET", query: {} } as unknown as NextApiRequest, r.res);
    expect(r.get().statusCode).toBe(401);
    expect(mockUserUploadStore).not.toHaveBeenCalled();
  });

  test("POST uploads file, defaults filename to 'image', sets security headers, and closes store", async () => {
    const raw = Buffer.from("png-bytes");
    mockGetRawBody.mockResolvedValueOnce(raw);
    mockStore.put.mockResolvedValueOnce({ name: `${SHA64}-sprite.png`, mediaType: "image/png" });

    const r1 = makeRes();
    await uploadsHandler(
      { method: "POST", query: { filename: "sprite.png" } } as unknown as NextApiRequest,
      r1.res
    );
    expect(r1.get().statusCode).toBe(201);
    expect(r1.get().headers["Cache-Control"]).toBe("private, no-store");
    expect(r1.get().headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(r1.get().body).toEqual({
      url: `/api/authoring/uploads?owner=${encodeURIComponent(USER_UUID)}&name=${encodeURIComponent(`${SHA64}-sprite.png`)}`,
      mediaType: "image/png",
    });
    expect(mockStore.put).toHaveBeenCalledWith("sprite.png", raw);
    expect(mockStore.close).toHaveBeenCalledTimes(1);

    mockGetRawBody.mockResolvedValueOnce(raw);
    mockStore.put.mockResolvedValueOnce({ name: `${SHA64}-image.png`, mediaType: "image/png" });
    const r2 = makeRes();
    await uploadsHandler({ method: "POST", query: {} } as unknown as NextApiRequest, r2.res);
    expect(r2.get().statusCode).toBe(201);
    expect(mockStore.put).toHaveBeenCalledWith("image", raw);
  });

  test("GET artifact serves images inline and forces sanitized attachment disposition for non-images", async () => {
    const imgBytes = Buffer.from([1, 2, 3]);
    mockStore.getArtifact.mockResolvedValueOnce({ bytes: imgBytes, mediaType: "image/png" });
    const rImg = makeRes();
    await uploadsHandler(
      { method: "GET", query: { artifact: "sprites/hero.png" } } as unknown as NextApiRequest,
      rImg.res
    );
    expect(rImg.get().statusCode).toBe(200);
    expect(rImg.get().headers["Content-Type"]).toBe("image/png");
    expect(rImg.get().headers["Content-Disposition"]).toBeUndefined();
    expect(rImg.get().body).toEqual(imgBytes);

    const zipBytes = Buffer.from("PK\x03\x04");
    mockStore.getArtifact.mockResolvedValueOnce({ bytes: zipBytes, mediaType: "application/zip" });
    const rZip = makeRes();
    await uploadsHandler(
      { method: "GET", query: { artifact: "exports/bad name$!.zip" } } as unknown as NextApiRequest,
      rZip.res
    );
    expect(rZip.get().statusCode).toBe(200);
    expect(rZip.get().headers["Content-Type"]).toBe("application/zip");
    expect(rZip.get().headers["Content-Disposition"]).toBe('attachment; filename="bad_name__.zip"');
    expect(rZip.get().body).toEqual(zipBytes);
  });

  test("GET by 64-hex hash serves content-addressed upload", async () => {
    const bytes = Buffer.from("hash-img");
    mockStore.getByHash.mockResolvedValueOnce({ bytes, mediaType: "image/webp" });
    const r = makeRes();
    await uploadsHandler(
      { method: "GET", query: { hash: ` ${SHA64.toUpperCase()} ` } } as unknown as NextApiRequest,
      r.res
    );
    expect(r.get().statusCode).toBe(200);
    expect(r.get().headers["Content-Type"]).toBe("image/webp");
    expect(mockStore.getByHash).toHaveBeenCalledWith(SHA64.toUpperCase());
    expect(r.get().body).toEqual(bytes);
  });

  test("GET owner+name enforces owner isolation and sets attachment disposition for non-images", async () => {
    const rOtherOwner = makeRes();
    await uploadsHandler(
      {
        method: "GET",
        query: { owner: "99999999-9999-4999-8999-999999999999", name: `${SHA64}-a.png` },
      } as unknown as NextApiRequest,
      rOtherOwner.res
    );
    expect(rOtherOwner.get().statusCode).toBe(404);
    expect(rOtherOwner.get().body).toEqual({ error: "Attachment unavailable." });
    expect(mockStore.get).not.toHaveBeenCalled();

    const rMissingName = makeRes();
    await uploadsHandler(
      { method: "GET", query: { owner: USER_UUID } } as unknown as NextApiRequest,
      rMissingName.res
    );
    expect(rMissingName.get().statusCode).toBe(404);

    const pngBytes = Buffer.from("img");
    mockStore.get.mockResolvedValueOnce({ bytes: pngBytes, mediaType: "image/png" });
    const rImg = makeRes();
    await uploadsHandler(
      { method: "GET", query: { owner: USER_UUID, name: `${SHA64}-a.png` } } as unknown as NextApiRequest,
      rImg.res
    );
    expect(rImg.get().statusCode).toBe(200);
    expect(rImg.get().headers["Content-Disposition"]).toBeUndefined();

    const txtBytes = Buffer.from("hello");
    mockStore.get.mockResolvedValueOnce({ bytes: txtBytes, mediaType: "text/plain" });
    const rTxt = makeRes();
    await uploadsHandler(
      { method: "GET", query: { owner: USER_UUID, name: `${SHA64}-notes.txt` } } as unknown as NextApiRequest,
      rTxt.res
    );
    expect(rTxt.get().statusCode).toBe(200);
    expect(rTxt.get().headers["Content-Disposition"]).toBe("attachment");
    expect(rTxt.get().headers["Content-Type"]).toBe("text/plain");
  });

  test("maps UserFilesError, 413 payload limit, S3 403/404, and 503 upstream failures properly", async () => {
    mockStore.getArtifact.mockRejectedValueOnce(new UserFilesError(404, "Artifact unavailable."));
    const rTraversal = makeRes();
    await uploadsHandler(
      { method: "GET", query: { artifact: "../../etc/passwd" } } as unknown as NextApiRequest,
      rTraversal.res
    );
    expect(rTraversal.get().statusCode).toBe(404);
    expect(rTraversal.get().body).toEqual({ error: "Artifact unavailable." });
    expect(mockRecordFailure).not.toHaveBeenCalled();

    mockGetRawBody.mockRejectedValueOnce(Object.assign(new Error("entity too large"), { status: 413 }));
    const r413 = makeRes();
    await uploadsHandler(
      { method: "POST", query: { filename: "huge.png" } } as unknown as NextApiRequest,
      r413.res
    );
    expect(r413.get().statusCode).toBe(413);
    expect(r413.get().body).toEqual({ error: "Choose a file under 8 MB." });
    expect(mockRecordFailure).not.toHaveBeenCalled();

    mockStore.get.mockRejectedValueOnce({ $metadata: { httpStatusCode: 403 } });
    const rS3Forbidden = makeRes();
    await uploadsHandler(
      { method: "GET", query: { owner: USER_UUID, name: `${SHA64}-a.png` } } as unknown as NextApiRequest,
      rS3Forbidden.res
    );
    expect(rS3Forbidden.get().statusCode).toBe(404);
    expect(rS3Forbidden.get().body).toEqual({ error: "Attachment unavailable." });
    expect(mockRecordFailure).not.toHaveBeenCalled();

    const upstreamErr = new Error("S3 network reset");
    mockStore.get.mockRejectedValueOnce(upstreamErr);
    const r503 = makeRes();
    await uploadsHandler(
      { method: "GET", query: { owner: USER_UUID, name: `${SHA64}-a.png` } } as unknown as NextApiRequest,
      r503.res
    );
    expect(r503.get().statusCode).toBe(503);
    expect(r503.get().body).toEqual({ error: "Attachment unavailable." });
    expect(mockRecordFailure).toHaveBeenCalledWith(upstreamErr);
    expect(mockStore.close).toHaveBeenCalledTimes(4);
  });
});

describe("/api/authoring/card-image integration", () => {
  test("rejects non-POST methods with 405 and Allow header, and stops when unauthenticated", async () => {
    const r405 = makeRes();
    await cardImageHandler({ method: "GET" } as NextApiRequest, r405.res);
    expect(r405.get().statusCode).toBe(405);
    expect(r405.get().headers["Allow"]).toBe("POST");
    expect(r405.get().headers["Cache-Control"]).toBe("private, no-store");
    expect(mockAuth).not.toHaveBeenCalled();

    mockAuth.mockImplementationOnce(async (_req: NextApiRequest, res: NextApiResponse) => {
      res.status(401).json({ error: "Authentication required" });
      return null;
    });
    const r401 = makeRes();
    await cardImageHandler({ method: "POST", body: { name: "Fox" } } as NextApiRequest, r401.res);
    expect(r401.get().statusCode).toBe(401);
  });

  test("validates card name and description bounds with 400", async () => {
    const invalidBodies: unknown[] = [
      null,
      "not-an-object",
      [],
      { description: "missing name" },
      { name: "x".repeat(201) },
      { name: "Valid", description: 123 },
      { name: "Valid", description: "y".repeat(6001) },
    ];
    for (const body of invalidBodies) {
      const r = makeRes();
      await cardImageHandler({ method: "POST", body } as NextApiRequest, r.res);
      expect(r.get().statusCode).toBe(400);
      expect(r.get().body).toEqual({ error: "Invalid card for preview." });
    }
  });

  test("blocks SSRF URLs, path traversal, and raw 64-hex hashes in sprite.named with 422", async () => {
    const badSprites: unknown[] = [
      "http://169.254.169.254/latest/meta-data",
      "file:///etc/passwd",
      "../../secret.png",
      "C:\\Windows\\win.ini",
      SHA64,
      12345,
    ];
    for (const named of badSprites) {
      const r = makeRes();
      await cardImageHandler(
        { method: "POST", body: { name: "Ember Fox", art: { sprite: { named } } } } as NextApiRequest,
        r.res
      );
      expect(r.get().statusCode).toBe(422);
      expect(r.get().body).toEqual({ error: "Supply sprite pixels or a built-in sprite name." });
    }
    expect(mockRenderCardImage).not.toHaveBeenCalled();
  });

  test("renders card PNG for built-in sprite or data URL and respects portrait view query", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    mockRenderCardImage.mockResolvedValueOnce(png);
    const body1 = { name: "Ember Fox", description: "Deal 2 damage.", art: { sprite: { named: "ember_fox" } } };
    const r1 = makeRes();
    await cardImageHandler({ method: "POST", body: body1, query: {} } as unknown as NextApiRequest, r1.res);
    expect(r1.get().statusCode).toBe(200);
    expect(r1.get().headers["Content-Type"]).toBe("image/png");
    expect(r1.get().body).toEqual(png);
    expect(mockRenderCardImage).toHaveBeenCalledWith(body1, undefined, false);

    mockRenderCardImage.mockResolvedValueOnce(png);
    const body2 = {
      name: "Ember Fox",
      art: { sprite: { named: `data:image/png;base64,${VALID_PNG_B64}` } },
    };
    const r2 = makeRes();
    await cardImageHandler(
      { method: "POST", body: body2, query: { view: "portrait" } } as unknown as NextApiRequest,
      r2.res
    );
    expect(r2.get().statusCode).toBe(200);
    expect(mockRenderCardImage).toHaveBeenCalledWith(body2, undefined, true);
  });

  test("maps PreviewInputError to 422 and unexpected renderer errors to 503", async () => {
    mockRenderCardImage.mockRejectedValueOnce(new PreviewInputError("Sprite exceeds 256px"));
    const r422 = makeRes();
    await cardImageHandler({ method: "POST", body: { name: "Ember Fox" } } as NextApiRequest, r422.res);
    expect(r422.get().statusCode).toBe(422);
    expect(r422.get().body).toEqual({ error: "Sprite exceeds 256px" });

    mockRenderCardImage.mockRejectedValueOnce(new Error("Canvas crashed"));
    const r503 = makeRes();
    await cardImageHandler({ method: "POST", body: { name: "Ember Fox" } } as NextApiRequest, r503.res);
    expect(r503.get().statusCode).toBe(503);
    expect(r503.get().body).toEqual({ error: "The card preview is temporarily unavailable." });
  });
});
