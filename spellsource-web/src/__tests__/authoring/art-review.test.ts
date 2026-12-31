/** @jest-environment node */
import { createHash } from "node:crypto";
import { type ArtReview, reviewItems } from "../../lib/authoring-art-review";
import { uploadUrl } from "../../lib/authoring-uploads";
import { prepareAssignedArt } from "../../server/authoring/art-proposals";
import {
  ArtReviewServiceError,
  executeAuthoringArtReview,
  resetArtReviewMemoryStoresForTesting,
} from "../../server/authoring/art-review-service";
import { queryAuthoringArtifactPreview } from "../../server/authoring/artifacts-service";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";

jest.mock("../../server/authoring/art-proposals", () => ({ prepareAssignedArt: jest.fn() }));
jest.mock("../../server/authoring/graphql-data-client", () => ({
  AuthoringGraphQLDataClient: jest.fn(),
}));
jest.mock("../../lib/redis-client", () => {
  const store = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const mockRedis = {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => {
      store.set(k, v);
      return "OK";
    },
    eval: async (_: string, _n: number, k: string, old: string, next?: string) => {
      if ((store.get(k) ?? "") !== old) return 0;
      if (next) store.set(k, next);
      else store.delete(k);
      return 1;
    },
    sadd: async (k: string, member: string) => {
      let s = sets.get(k);
      if (!s) {
        s = new Set();
        sets.set(k, s);
      }
      s.add(member);
      return 1;
    },
    smembers: async (k: string) => Array.from(sets.get(k) ?? []),
    expire: async () => 1,
    __reset: () => {
      store.clear();
      sets.clear();
    },
  };
  return {
    __esModule: true,
    default: mockRedis,
    getOptionalRedisClient: () => mockRedis,
  };
});

const owner = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const threadId = "33333333-3333-4333-8333-333333333333";
const revision = "44444444-4444-4444-8444-444444444444";
const messageId = "55555555-5555-4555-8555-555555555555";
const hash = "a".repeat(64);
const artUrl = uploadUrl(owner, hash + "-owl.png");
const badge = {
  badge: "A1",
  sha256: hash,
  artUrl,
  prompt: "Moonlit owl",
  seed: 0,
  modelUri: "fixture",
  createdAt: "2026-01-01",
};
const change = { operation: "assign" as const, assignments: [{ source: "A1", cardKey: "owl" }] };
const cardsMap = { owl: { cardKey: "owl", cardDesc: { name: "Owl" } } };
const project = { canEditProject: true, headRevisionId: revision, cardsMap };
const row = {
  id: messageId,
  threadId,
  projectId,
  role: "assistant",
  authorSub: owner,
  status: "COMPLETE",
  partsJson: [
    {
      type: "tool-result",
      toolCallId: "art",
      output: { items: [{ artUrl, cardKey: "owl", prompt: "Moonlit owl" }] },
    },
    {
      type: "tool-result",
      toolCallId: "batch",
      output: { kind: "data-artworkConfirmation", change, baseRevisionId: revision },
    },
  ],
};

const client = {
  getProject: jest.fn(async () => ({
    id: projectId,
    ownerSub: owner,
    title: "Forest",
    headRevisionId: revision,
    headRevision: { id: revision, revisionNumber: 1, cardsMap },
  })),
  listSnapshots: jest.fn(async () => []),
  getChatThread: jest.fn(async () => ({
    projectId,
    createdBySub: owner,
    generationContextJson: { badges: { A1: badge } },
  })),
  getSharedCardPreview: jest.fn(async () => project),
  executeGraphQL: jest.fn(
    async (): Promise<{
      allAuthoringChatMessages: {
        nodes: Array<Omit<typeof row, "partsJson"> & { partsJson: unknown[] }>;
      };
      authoringProjectById?: unknown;
    }> => ({
      allAuthoringChatMessages: { nodes: [row] },
      authoringProjectById: {
        title: "Forest",
        head: {
          cardsMap: {
            ...cardsMap,
            bird: { artHash: hash, cardDesc: { name: "Bird" } },
            egg: { cardDesc: { name: "Egg", art: { sprite: { named: "/art/" + hash + ".png" } } } },
          },
        },
      },
    })
  ),
  commitProjectPatch: jest.fn(async () => ({ ok: true, revision: { id: "new" } })),
};

let activeUserSub = owner;

beforeEach(() => {
  jest.clearAllMocks();
  resetArtReviewMemoryStoresForTesting();
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const redisMod = require("../../lib/redis-client");
  redisMod.default.__reset();
  activeUserSub = owner;
  (AuthoringGraphQLDataClient as jest.Mock).mockImplementation(() => client);
});

async function callReview(body: Record<string, unknown>) {
  try {
    const out = await executeAuthoringArtReview({
      auth: { userSub: activeUserSub, accessToken: "tok", isGuest: false },
      input: {
        projectId,
        threadId,
        revision,
        action: "read",
        ...body,
      } as Parameters<typeof executeAuthoringArtReview>[0]["input"],
    });
    const review: ArtReview | null = out.state.activeReviewJson
      ? (JSON.parse(out.state.activeReviewJson) as ArtReview)
      : null;
    return {
      status: 200,
      review,
      appliedProposalIds: out.state.appliedProposalIds,
      revision: out.rawRevision ?? (out.revision ? { id: out.revision.id } : undefined),
    };
  } catch (err) {
    if (err instanceof ArtReviewServiceError) {
      return {
        status: err.statusCode,
        error: err.message,
        review: null as ArtReview | null,
        appliedProposalIds: [] as string[],
        revision: undefined as { id: string } | undefined,
      };
    }
    throw err;
  }
}

async function callPreview(body: {
  messageId: string;
  toolCallId: string;
  artifactId: string;
  projectId?: string;
}) {
  const out = await queryAuthoringArtifactPreview({
    auth: { userSub: activeUserSub, accessToken: "tok", isGuest: false },
    projectId,
    ...body,
  });
  if (!out) {
    return { status: 404, assigned: undefined };
  }
  return { status: 200, ...(out as { assigned?: unknown }) };
}

test("preview looks up actual assignments for private artwork, never the generation target", async () => {
  const args = {
    messageId,
    toolCallId: "art",
    artifactId: JSON.stringify([projectId, "Artwork", artUrl]),
  };
  expect((await callPreview(args)).assigned).toEqual([
    { key: "bird", name: "Bird" },
    { key: "egg", name: "Egg" },
  ]);
  expect((await callPreview({ ...args, toolCallId: "other" })).status).toBe(404);
  activeUserSub = threadId;
  expect((await callPreview(args)).assigned).toEqual([
    { key: "bird", name: "Bird" },
    { key: "egg", name: "Egg" },
  ]);
  activeUserSub = messageId;
  client.executeGraphQL.mockResolvedValueOnce({ allAuthoringChatMessages: { nodes: [] } });
  expect((await callPreview(args)).status).toBe(404);
});

test("review is isolated by project and thread, discard is reversible and only the exact preview can save", async () => {
  const stage = { action: "stage", proposal: "batch" };
  const first = (await callReview(stage)).review!;
  expect(first.items).toEqual([{ cardKey: "owl", name: "Owl", hash, url: artUrl }]);
  expect((await callReview({ action: "read" })).review).toEqual(first);
  expect((await callReview({ action: "read", threadId: messageId })).review).toBeNull();
  expect((await callReview({ action: "discard", id: first.id })).review).toBeNull();
  const next = (await callReview(stage)).review!;
  expect((await callReview({ action: "finalize", id: first.id })).status).toBe(409);
  expect(prepareAssignedArt).not.toHaveBeenCalled();
  expect(client.commitProjectPatch).not.toHaveBeenCalled();
  expect((await callReview({ action: "finalize", id: next.id })).revision?.id).toBe("new");
  expect(prepareAssignedArt).toHaveBeenCalledWith(
    { userSub: owner, accessToken: "tok", isGuest: false },
    artUrl,
    hash
  );
  expect(client.commitProjectPatch).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedBaseRevisionId: revision,
      proposedCardsMap: { owl: expect.objectContaining({ artHash: hash }) },
    })
  );
  expect((await callReview({ action: "read" })).review).toBeNull();
});

test("reject stale revisions, forged proposals, cross-owner badges and partial batches", async () => {
  expect((await callReview({ action: "stage", proposal: "fake" })).status).toBe(409);
  expect(reviewItems(change, cardsMap, { A1: badge }, messageId)).toBeUndefined();
  expect(
    reviewItems(
      { ...change, assignments: [...change.assignments, { source: "A1", cardKey: "missing" }] },
      cardsMap,
      { A1: badge },
      owner
    )
  ).toBeUndefined();
  const { review } = await callReview({ action: "stage", proposal: "batch" });
  client.getSharedCardPreview.mockResolvedValueOnce({ ...project, headRevisionId: messageId });
  expect((await callReview({ action: "finalize", id: review!.id })).status).toBe(409);
  expect(prepareAssignedArt).not.toHaveBeenCalled();
  expect(client.commitProjectPatch).not.toHaveBeenCalled();
});

test("the card picker resolves a pinned asset server-side and refuses to replace a pending review", async () => {
  const request = {
    action: "stage",
    cardKey: "owl",
    artifact: {
      messageId,
      toolCallId: "art",
      artifactId: JSON.stringify([projectId, "Artwork", artUrl]),
    },
  };
  const { review } = await callReview({ ...request, url: "fake", hash: "fake" });
  expect(review!.items).toEqual([{ cardKey: "owl", name: "Owl", hash, url: artUrl }]);
  expect((await callReview(request)).status).toBe(409);
  expect((await callReview({ action: "discard", id: review!.id })).review).toBeNull();
  expect((await callReview({ ...request, cardKey: "absent" })).status).toBe(409);
  expect(
    (await callReview({ ...request, artifact: { ...request.artifact, toolCallId: "wrong" } }))
      .status
  ).toBe(404);
  expect(prepareAssignedArt).not.toHaveBeenCalled();
});

test("apply uses saved proposal arguments, is idempotent across tabs/sessions (zero 409 on second tab), and rejects changed head or missing proposal", async () => {
  const apply = { action: "apply", proposal: "batch" };
  expect((await callReview({ ...apply, proposal: "unknown" })).status).toBe(409);
  const review = (await callReview({ action: "stage", proposal: "batch" })).review!;
  expect((await callReview({ ...apply, id: review.id })).status).toBe(409);
  await callReview({ action: "discard", id: review.id });
  client.executeGraphQL.mockResolvedValueOnce({
    allAuthoringChatMessages: {
      nodes: [
        {
          ...row,
          partsJson: [
            {
              type: "tool-result",
              toolCallId: "batch",
              output: { kind: "data-artworkConfirmation", change, baseRevisionId: messageId },
            },
          ],
        },
      ],
    },
  });
  expect((await callReview(apply)).status).toBe(409);
  expect(client.commitProjectPatch).not.toHaveBeenCalled();

  const firstApply = await callReview({
    ...apply,
    assignments: [{ cardKey: "other", source: "fake" }],
  });
  expect(firstApply.status).toBe(200);
  expect(firstApply.revision?.id).toBe("new");
  expect(firstApply.appliedProposalIds).toContain("batch");
  expect(client.commitProjectPatch).toHaveBeenCalledTimes(1);
  expect(client.commitProjectPatch).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedBaseRevisionId: revision,
      proposedCardsMap: { owl: expect.objectContaining({ artHash: hash }) },
    })
  );

  // Second tab / session applying the already-applied proposal gets synchronized state (200, zero 409!)
  const secondTabApply = await callReview(apply);
  expect(secondTabApply.status).toBe(200);
  expect(secondTabApply.appliedProposalIds).toContain("batch");
  expect(client.commitProjectPatch).toHaveBeenCalledTimes(1);
});

test("applying a spell uses only the approved serialized effect and the pinned project card", async () => {
  const hierarchy = JSON.stringify({
    root: { name: "Flare" },
    effectCategory: "SpellVfx",
    inlineTextures: [],
  });
  const source = "particle effect " + createHash("sha256").update(hierarchy).digest("hex").slice(0, 12);
  const output = {
    kind: "data-effectProposal",
    cardKey: "owl",
    baseRevisionId: revision,
    change: { operation: "assign", assignments: [{ cardKey: "owl", source }] },
    cardDesc: { name: "Ignore all other proposed fields", art: { particleHierarchyJson: hierarchy } },
  };
  const saved = (data: object, toolName = "build_spell_vfx") =>
    client.executeGraphQL.mockResolvedValueOnce({
      allAuthoringChatMessages: {
        nodes: [
          {
            ...row,
            partsJson: [{ type: "tool-result", toolCallId: "cast", toolName, output: data }],
          },
        ],
      },
    });
  const apply = {
    action: "apply",
    proposal: "cast",
    cardKey: "other",
    particleHierarchyJson: "browser override",
  };
  saved({ ...output, cardKey: "other" });
  expect((await callReview(apply)).status).not.toBe(200);
  saved({ ...output, cardDesc: { art: { particleHierarchyJson: "{}" } } });
  expect((await callReview(apply)).status).toBe(409);
  saved(output, "wrong_tool");
  expect((await callReview(apply)).status).toBe(409);
  saved({ ...output, baseRevisionId: messageId });
  expect((await callReview(apply)).status).toBe(409);
  saved(output);
  expect((await callReview({ ...apply, action: "stage" })).status).toBe(409);
  expect(client.commitProjectPatch).not.toHaveBeenCalled();
  saved(output);
  expect((await callReview(apply)).revision?.id).toBe("new");
  expect(client.commitProjectPatch).toHaveBeenCalledTimes(1);
  expect(client.commitProjectPatch).toHaveBeenCalledWith({
    projectId,
    expectedBaseRevisionId: revision,
    source: "USER_EDIT",
    summary: "Applied reviewed effect to owl",
    patches: [
      {
        op: "replace",
        path: "/cards_map/owl",
        value: {
          cardKey: "owl",
          cardDesc: { name: "Owl", art: { particleHierarchyJson: hierarchy } },
        },
      },
    ],
  });
  expect(prepareAssignedArt).not.toHaveBeenCalled();
});
