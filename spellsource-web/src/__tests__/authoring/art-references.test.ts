import { createAuthoringAgentTools } from "../../server/authoring/tools";
import { enqueueFlux3RedisArtJob, resolveArtRedisUrl } from "../../pages/api/art/generate";

jest.mock("ai", () => ({tool: (definition: unknown) => definition}));
jest.mock("../../pages/api/art/generate", () => ({
  enqueueFlux3RedisArtJob: jest.fn(),
  resolveArtRedisUrl: jest.fn(),
}));

const redisUrl = resolveArtRedisUrl as jest.MockedFunction<typeof resolveArtRedisUrl>;
const enqueue = enqueueFlux3RedisArtJob as jest.MockedFunction<typeof enqueueFlux3RedisArtJob>;

const reference = "a".repeat(64);
const sheet = "b".repeat(64);
const output = "c".repeat(64);

function fixture() {
  const release = jest.fn();
  const registerArtAsset = jest.fn();
  const execute = createAuthoringAgentTools({
    projectId: "project", userSub: "artist", threadId: "thread", styleSheetReference: sheet,
    quotaManager: {acquireLease: async () => ({release}), recordUsage: jest.fn()},
    gqlClient: {registerArtAsset},
    sandboxClient: {callInPodArtMcpTool: async () => ({enhancedPrompt: "a green sprite"})},
    getHeadState: async () => ({generationContext: {badges: {A1: {sha256: reference}}, nextSeriesIndex: 1}}),
    onGenerationContextUpdated: jest.fn(),
  } as any).generate_card_art_variations.execute!;
  return {run: (referenceBadge = "A1") => execute({
    brief: "a green sprite", referenceBadge, batchSize: 1, view: "2:1 dimetric", backgroundSource: "border"
  }, {} as any), release, registerArtAsset};
}

beforeEach(() => {
  jest.resetAllMocks();
  redisUrl.mockReturnValue("redis://localhost");
});

test("a variation submits the source image and the locked sheet and registers the worker result", async () => {
  enqueue.mockResolvedValue({
    jobId: "job", status: "COMPLETED", urls: [], items: [{sha256: output, url: "/art/result.png", seed: 17}]
  });
  const {run, registerArtAsset} = fixture();
  await run("a1");
  expect(enqueueFlux3RedisArtJob).toHaveBeenCalledWith(expect.objectContaining({
    referenceArtHash: reference, styleSheetArtHash: sheet, projection: "iso_2to1"
  }));
  expect(registerArtAsset).toHaveBeenCalledWith(expect.objectContaining({entry: expect.objectContaining({sha256: output})}));
});

test.each(["unknown reference", "missing worker", "empty result"])("%s cannot create a gallery asset", async failure => {
  if (failure === "missing worker") redisUrl.mockReturnValue(undefined);
  enqueue.mockResolvedValue({jobId: "job", status: "COMPLETED", urls: []});
  const {run, registerArtAsset, release} = fixture();
  await expect(run(failure === "unknown reference" ? "Z9" : "A1")).rejects.toThrow();
  expect(registerArtAsset).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(1);
});
