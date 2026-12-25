/** @jest-environment node */
import type { NextApiRequest, NextApiResponse } from "next";
import searchHandler from "../../pages/api/authoring/search";
import artifactsHandler from "../../pages/api/authoring/artifacts";
import { decodeIndex, searchOperation } from "../../lib/workshop-search";
import { requireAuthoringApiAuth } from "../../server/authoring/request-auth";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";

jest.mock("../../server/authoring/request-auth", () => ({
  requireAuthoringApiAuth: jest.fn(),
}));

const mockAuth = requireAuthoringApiAuth as jest.Mock;
const execGqlSpy = jest.spyOn(AuthoringGraphQLDataClient.prototype, "executeGraphQL");

function makeRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown;
  let ended = false;
  const res = {
    setHeader: jest.fn((k: string, v: string) => {
      headers[k] = v;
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

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.mockResolvedValue({ userSub: "user-1", accessToken: "tok" });
});

describe("/api/authoring/search integration", () => {
  test("rejects invalid query or oversized cursor with 400", async () => {
    const r1 = makeRes();
    await searchHandler({ method: "POST", body: { query: "query Bad { x }" } } as NextApiRequest, r1.res);
    expect(r1.get().statusCode).toBe(400);

    const r2 = makeRes();
    await searchHandler(
      { method: "POST", body: { query: searchOperation, variables: { after: "x".repeat(2049) } } } as NextApiRequest,
      r2.res
    );
    expect(r2.get().statusCode).toBe(400);
  });

  test("returns owner-scoped compressed search index and pagination cursor", async () => {
    execGqlSpy.mockResolvedValueOnce({
      allAuthoringChatMessages: {
        nodes: [
          {
            id: "m1",
            role: "assistant",
            authorSub: "user-1",
            projectId: "proj-1",
            threadId: "t-1",
            partsJson: JSON.stringify([{ type: "text", text: "Created Ember Fox card" }]),
          },
          {
            id: "m2",
            role: "assistant",
            authorSub: "other-user",
            projectId: "proj-2",
            threadId: "t-2",
            partsJson: JSON.stringify([{ type: "text", text: "Secret other user text" }]),
          },
        ],
        pageInfo: { hasNextPage: true, endCursor: "cursor-2" },
      },
    });

    const r = makeRes();
    await searchHandler(
      { method: "POST", body: { query: searchOperation, variables: { after: null } } } as NextApiRequest,
      r.res
    );
    const out = r.get();
    expect(out.statusCode).toBe(200);
    expect(out.headers["Cache-Control"]).toBe("private, no-store");
    const page = (out.body as any).data.workshopSearch;
    expect(page.after).toBe("cursor-2");
    const decoded = decodeIndex(Buffer.from(page.gzipBase64, "base64"));
    expect(JSON.stringify(decoded)).not.toContain("Secret other user text");
  });

  test("returns 502 when upstream GraphQL fails", async () => {
    execGqlSpy.mockRejectedValueOnce(new Error("DB timeout"));
    const r = makeRes();
    await searchHandler(
      { method: "POST", body: { query: searchOperation, variables: {} } } as NextApiRequest,
      r.res
    );
    expect(r.get().statusCode).toBe(502);
  });
});

describe("/api/authoring/artifacts integration", () => {
  test("validates tab, artifact kind, and cursor length", async () => {
    const r1 = makeRes();
    await artifactsHandler({ method: "GET", query: { tab: "invalid" } } as unknown as NextApiRequest, r1.res);
    expect(r1.get().statusCode).toBe(400);

    const r2 = makeRes();
    await artifactsHandler(
      { method: "GET", query: { tab: "artifacts", kind: "not_a_real_kind" } } as unknown as NextApiRequest,
      r2.res
    );
    expect(r2.get().statusCode).toBe(400);

    const r3 = makeRes();
    await artifactsHandler(
      { method: "GET", query: { tab: "uploads", kind: "card" } } as unknown as NextApiRequest,
      r3.res
    );
    expect(r3.get().statusCode).toBe(400);
  });

  test("fetches assistant artifacts and handles upstream errors with 502", async () => {
    execGqlSpy.mockResolvedValueOnce({
      allAuthoringChatMessages: {
        nodes: [],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    });
    const r1 = makeRes();
    await artifactsHandler({ method: "GET", query: { tab: "artifacts" } } as unknown as NextApiRequest, r1.res);
    expect(r1.get().statusCode).toBe(200);
    expect(r1.get().body).toEqual({ items: [], after: null });

    execGqlSpy.mockRejectedValueOnce(new Error("upstream down"));
    const r2 = makeRes();
    await artifactsHandler({ method: "GET", query: { tab: "uploads" } } as unknown as NextApiRequest, r2.res);
    expect(r2.get().statusCode).toBe(502);
  });
});
