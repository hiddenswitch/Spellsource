/** @jest-environment node */
import { createHash } from "node:crypto";
import { uploadUrl } from "../../lib/authoring-uploads";
import { SpellsourceToolCore } from "../../server/authoring/core/tool-core";
import { resolveProjectArt } from "../../server/authoring/project-art";
import { storeContentAddressedArt } from "../../lib/s3-storage";
import { userUploadStore } from "../../server/authoring/user-files";

jest.mock("../../pages/api/art/generate", () => ({ submitArtPrompt: jest.fn() }));
jest.mock("../../server/authoring/user-files", () => ({ userUploadStore: jest.fn() }));
jest.mock("../../lib/s3-storage", () => ({
  storeContentAddressedArt: jest.fn(),
  getS3Object: jest.fn().mockRejectedValue(new Error("missing")),
}));

const owner = "11111111-1111-4111-8111-111111111111";
const projectId = "set";
const bytes = Buffer.from("private pixels");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const name = sha256 + "-owl.png";
const badge = { badge: "A1", sha256, artUrl: uploadUrl(owner, name) };
const original = {
  projectId,
  createdBySub: owner,
  id: "original",
  generationContextJson: { badges: { A1: badge } },
};
const get = jest.fn(async () => ({ bytes }));
const commitProjectPatch = jest.fn(async () => ({ ok: false }));
const listChatThreads = jest.fn(async () => [original]);
const core = new SpellsourceToolCore({
  projectId,
  threadId: "other",
  userSub: owner,
  accessToken: "token",
  authorizeArtwork: async () => true,
  gqlClient: { listChatThreads, commitProjectPatch },
  getHeadState: async () => ({
    cardsMap: {},
    generationContext: {
      badges: { A1: { ...badge, sha256: "b".repeat(64), artUrl: "/art/" + "b".repeat(64) + ".png" } },
    },
  }),
} as any);
const update = {
  summary: "Assign prior art",
  cards: Array.from({ length: 14 }, (_, i) => ({ cardKey: "owl_" + i, assignBadgeOrArtHash: sha256 })),
};
beforeEach(() => {
  jest.clearAllMocks();
  (userUploadStore as jest.Mock).mockReturnValue({ get, close: jest.fn() });
});
test("a batch from a different conversation restores the exact private hash once before committing", async () => {
  await core.upsertCards(update);
  expect(listChatThreads).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledWith(name);
  expect(storeContentAddressedArt).toHaveBeenCalledTimes(1);
  expect(storeContentAddressedArt).toHaveBeenCalledWith(bytes);
  expect((storeContentAddressedArt as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
    commitProjectPatch.mock.invocationCallOrder[0]
  );
});
test("missing, cross-owner or cross-project artwork cannot leave a dead hash in a revision", async () => {
  listChatThreads.mockResolvedValueOnce([
    { ...original, createdBySub: "stranger" },
    { ...original, projectId: "different" },
  ]);
  await expect(core.upsertCards(update)).rejects.toThrow("Artwork unavailable");
  expect(commitProjectPatch).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});
test("private files must match the selected digest and staging never publishes", async () => {
  expect((await resolveProjectArt({ listChatThreads } as any, owner, projectId, [sha256])).get(sha256)).toBe(
    badge.artUrl
  );
  get.mockResolvedValueOnce({ bytes: Buffer.from("other") });
  await expect(core.upsertCards(update)).rejects.toThrow("Artwork reference changed");
  expect(storeContentAddressedArt).not.toHaveBeenCalled();
  expect(commitProjectPatch).not.toHaveBeenCalled();
});
test("resolveProjectArt finds Besprited private upload hashes from thread messages", async () => {
  const bespritedHash = "14cb4cc1428be65cc8580101e0411492e3a0faeeab944ed63d7f76c2f8d8871c";
  const privateAfterUrl = `/api/authoring/uploads?owner=${owner}&name=${bespritedHash}-besprited-after.png`;
  const getThreadMessages = jest.fn(async () => [
    {
      id: "msg-1",
      partsJson: [
        {
          type: "tool-result",
          output: {
            strokeDiff: { afterUrl: privateAfterUrl },
          },
        },
      ],
    },
  ]);
  const resolved = await resolveProjectArt(
    {
      listChatThreads: async () => [{ id: "thread-1", projectId, createdBySub: owner, generationContextJson: {} }],
      getThreadMessages,
    } as any,
    owner,
    projectId,
    [bespritedHash],
    "thread-1"
  );
  expect(resolved.get(bespritedHash)).toBe(privateAfterUrl);
});
