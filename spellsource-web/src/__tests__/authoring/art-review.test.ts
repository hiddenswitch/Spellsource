/** @jest-environment node */
import {createHash} from "node:crypto";
import artReview from "../../pages/api/authoring/art-review";
import preview from "../../pages/api/authoring/artifact-preview";
import { uploadUrl } from "../../lib/authoring-uploads";
import { type ArtReview, reviewItems } from "../../lib/authoring-art-review";
import { prepareAssignedArt } from "../../server/authoring/art-proposals";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { requireAuthoringApiAuth } from "../../server/authoring/request-auth";

jest.mock("../../server/authoring/art-proposals", () => ({ prepareAssignedArt: jest.fn() }));
jest.mock("../../server/authoring/graphql-data-client", () => ({ AuthoringGraphQLDataClient: jest.fn() }));
jest.mock("../../server/authoring/request-auth", () => ({ requireAuthoringApiAuth: jest.fn() }));
jest.mock("../../lib/redis-client", () => {
  const store = new Map();
  return {
    get: async (k: string) => store.get(k) ?? null,
    eval: async (_: string, n: number, k: string, old: string, next?: string) => {
      if ((store.get(k) ?? "") !== old) return 0;
      if (next) store.set(k, next);
      else store.delete(k);
      return 1;
    },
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
  badge: "A1", sha256: hash, artUrl, prompt: "Moonlit owl", seed: 0, modelUri: "fixture", createdAt: "2026-01-01",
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
    { type: "tool-result", toolCallId: "batch", output: { kind: "data-artworkConfirmation", change, baseRevisionId: revision } },
  ],
};
const client = {
  getChatThread: jest.fn(async () => ({
    projectId,
    createdBySub: owner,
    generationContextJson: { badges: { A1: badge } },
  })),
  getSharedCardPreview: jest.fn(async () => project),
  executeGraphQL: jest.fn(async (): Promise<{
    allAuthoringChatMessages: {nodes: Array<Omit<typeof row, "partsJson"> & {partsJson: unknown[]}>};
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
  })),
  commitProjectPatch: jest.fn(async () => ({ ok: true, revision: { id: "new" } })),
};
beforeEach(() => {
  jest.clearAllMocks();
  (AuthoringGraphQLDataClient as jest.Mock).mockImplementation(() => client);
  (requireAuthoringApiAuth as jest.Mock).mockResolvedValue({ userSub: owner });
});
async function call(body: object, handler = artReview) {
  let status = 200;
  let data: {review: ArtReview; assigned: unknown; revision: {id: string}};
  const res = {
    setHeader() {},
    status(v: number) {
      status = v;
      return this;
    },
    json(v: unknown) {
      data = v as typeof data;
    },
    end() {},
  };
  await handler(
    {
      body: { projectId, threadId, revision, ...body },
      headers: { "content-type": "application/json" },
    } as Parameters<typeof handler>[0],
    res as unknown as Parameters<typeof handler>[1]
  );
  return { status, ...data! };
}
test("preview looks up actual assignments for private artwork, never the generation target", async () => {
  const args = { messageId, toolCallId: "art", artifactId: JSON.stringify([projectId, "Artwork", artUrl]) };
  expect((await call(args, preview)).assigned).toEqual([
    { key: "bird", name: "Bird" },
    { key: "egg", name: "Egg" },
  ]);
  expect((await call({ ...args, toolCallId: "other" }, preview)).status).toBe(404);
  // Assistant previews can be read by a collaborator who can read the
  // underlying message. An outsider's authenticated query returns no row.
  (requireAuthoringApiAuth as jest.Mock).mockResolvedValue({ userSub: threadId });
  expect((await call(args, preview)).assigned).toEqual([
    { key: "bird", name: "Bird" },
    { key: "egg", name: "Egg" },
  ]);
  (requireAuthoringApiAuth as jest.Mock).mockResolvedValue({ userSub: messageId });
  client.executeGraphQL.mockResolvedValueOnce({allAuthoringChatMessages: {nodes: []}});
  expect((await call(args, preview)).status).toBe(404);
});
test("review is isolated by owner and thread, discard is reversible and only the exact preview can save", async () => {
  const stage = { action: "stage", proposal: "batch" };
  const first = (await call(stage)).review;
  expect(first.items).toEqual([{ cardKey: "owl", name: "Owl", hash, url: artUrl }]);
  expect((await call({ action: "read" })).review).toEqual(first);
  expect((await call({ action: "read", threadId: messageId })).review).toBeNull();
  (requireAuthoringApiAuth as jest.Mock).mockResolvedValueOnce({ userSub: messageId });
  expect((await call({ action: "read" })).review).toBeNull();
  expect((await call({ action: "discard", id: first.id })).review).toBeNull();
  const next = (await call(stage)).review;
  expect((await call({ action: "finalize", id: first.id })).status).toBe(409);
  expect(prepareAssignedArt).not.toHaveBeenCalled();
  expect(client.commitProjectPatch).not.toHaveBeenCalled();
  expect((await call({ action: "finalize", id: next.id })).revision.id).toBe("new");
  expect(prepareAssignedArt).toHaveBeenCalledWith({ userSub: owner }, artUrl, hash);
  expect(client.commitProjectPatch).toHaveBeenCalledWith(
    expect.objectContaining({
      expectedBaseRevisionId: revision,
      proposedCardsMap: { owl: expect.objectContaining({ artHash: hash }) },
    })
  );
  expect((await call({ action: "read" })).review).toBeNull();
});
test("reject stale revisions, forged proposals, cross-owner badges and partial batches", async () => {
  expect((await call({ action: "stage", proposal: "fake" })).status).toBe(409);
  expect(reviewItems(change, cardsMap, { A1: badge }, messageId)).toBeUndefined();
  expect(
    reviewItems(
      { ...change, assignments: [...change.assignments, { source: "A1", cardKey: "missing" }] },
      cardsMap,
      { A1: badge },
      owner
    )
  ).toBeUndefined();
  const { review } = await call({ action: "stage", proposal: "batch" });
  client.getSharedCardPreview.mockResolvedValueOnce({ ...project, headRevisionId: messageId });
  expect((await call({ action: "finalize", id: review.id })).status).toBe(409);
  expect(prepareAssignedArt).not.toHaveBeenCalled();
  expect(client.commitProjectPatch).not.toHaveBeenCalled();
});
test("the card picker resolves a pinned asset server-side and refuses to replace a pending review", async () => {
  const request = {
    action: "stage",
    cardKey: "owl",
    artifact: { messageId, toolCallId: "art", artifactId: JSON.stringify([projectId, "Artwork", artUrl]) },
  };
  const { review } = await call({ ...request, url: "fake", hash: "fake" });
  expect(review.items).toEqual([{ cardKey: "owl", name: "Owl", hash, url: artUrl }]);
  expect((await call(request)).status).toBe(409);
  expect((await call({ action: "discard", id: review.id })).review).toBeNull();
  expect((await call({ ...request, cardKey: "absent" })).status).toBe(409);
  expect((await call({ ...request, artifact: { ...request.artifact, toolCallId: "wrong" } })).status).toBe(404);
  expect(prepareAssignedArt).not.toHaveBeenCalled();
});

test("apply uses saved proposal arguments once and rejects a changed head, missing proposal and active review", async () => {
  const apply = {action: "apply", proposal: "batch"};
  expect((await call({...apply, proposal: "unknown"})).status).toBe(409);
  const review = (await call({action: "stage", proposal: "batch"})).review;
  expect((await call({...apply, id: review.id})).status).toBe(409);
  await call({action: "discard", id: review.id});
  client.executeGraphQL.mockResolvedValueOnce({allAuthoringChatMessages: {nodes: [{
    ...row, partsJson: [{type: "tool-result", toolCallId: "batch",
      output: {kind: "data-artworkConfirmation", change, baseRevisionId: messageId}}]
  }]}});
  expect((await call(apply)).status).toBe(409);
  expect(client.commitProjectPatch).not.toHaveBeenCalled();
  expect((await call({...apply, assignments: [{cardKey: "other", source: "fake"}]})).revision.id).toBe("new");
  expect(client.commitProjectPatch).toHaveBeenCalledTimes(1);
  expect(client.commitProjectPatch).toHaveBeenCalledWith(expect.objectContaining({
    expectedBaseRevisionId: revision, proposedCardsMap: {owl: expect.objectContaining({artHash: hash})}
  }));
});

test("applying a spell uses only the approved serialized effect and the pinned project card", async () => {
  const hierarchy = JSON.stringify({root: {name: "Flare"}, effectCategory: "SpellVfx", inlineTextures: []});
  const source = "particle effect " + createHash("sha256").update(hierarchy).digest("hex").slice(0, 12);
  const output = {
    kind: "data-effectProposal", cardKey: "owl", baseRevisionId: revision,
    change: {operation: "assign", assignments: [{cardKey: "owl", source}]},
    cardDesc: {name: "Ignore all other proposed fields", art: {particleHierarchyJson: hierarchy}},
  };
  const saved = (data: object, toolName = "build_spell_vfx") =>
    client.executeGraphQL.mockResolvedValueOnce({allAuthoringChatMessages: {nodes: [{
      ...row, partsJson: [{type: "tool-result", toolCallId: "cast", toolName, output: data}]
    }]}});
  const apply = {action: "apply", proposal: "cast", cardKey: "other", particleHierarchyJson: "browser override"};
  saved({...output, cardKey: "other"});
  expect((await call(apply)).status).not.toBe(200);
  saved({...output, cardDesc: {art: {particleHierarchyJson: "{}"}}});
  expect((await call(apply)).status).toBe(409);
  saved(output, "wrong_tool");
  expect((await call(apply)).status).toBe(409);
  saved({...output, baseRevisionId: messageId});
  expect((await call(apply)).status).toBe(409);
  saved(output);
  expect((await call({...apply, action: "stage"})).status).toBe(409);
  expect(client.commitProjectPatch).not.toHaveBeenCalled();
  saved(output);
  expect((await call(apply)).revision.id).toBe("new");
  expect(client.commitProjectPatch).toHaveBeenCalledTimes(1);
  expect(client.commitProjectPatch).toHaveBeenCalledWith({
    projectId, expectedBaseRevisionId: revision, source: "USER_EDIT", summary: "Applied reviewed effect to owl",
    patches: [{op: "replace", path: "/cards_map/owl", value: {
      cardKey: "owl", cardDesc: {name: "Owl", art: {particleHierarchyJson: hierarchy}},
    }}],
  });
  expect(prepareAssignedArt).not.toHaveBeenCalled();
});
