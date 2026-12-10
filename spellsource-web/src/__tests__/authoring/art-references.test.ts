import { createAuthoringAgentTools } from "../../server/authoring/tools";
import { submitArtPrompt } from "../../pages/api/art/generate";

jest.mock("ai", () => ({tool: (definition: unknown) => definition}));
jest.mock("../../pages/api/art/generate", () => ({
  submitArtPrompt: jest.fn(),
}));

const enqueue = submitArtPrompt as jest.MockedFunction<typeof submitArtPrompt>;

const reference = "a".repeat(64);
const sheet = "b".repeat(64);
const output = "c".repeat(64);

function fixture(dimetricView = false, attachedImageReference?: string) {
  const enhance = jest.fn().mockResolvedValue({enhancedPrompt: "a green sprite"});
  const release = jest.fn();
  const appendArtSeries = jest.fn((_thread, items) => ({nextContext: {}, allocated: items, seriesPrefix: "B"}));
  const execute = createAuthoringAgentTools({
    projectId: "project", userSub: "artist", dimetricView, attachedImageReference, threadId: "thread", styleSheetReference: sheet,
    quotaManager: {acquireLease: async () => ({release}), recordUsage: jest.fn()},
    gqlClient: {appendArtSeries},
    sandboxClient: {callInPodArtMcpTool: enhance},
    getHeadState: async () => ({generationContext: {badges: {A1: {sha256: reference}}, nextSeriesIndex: 1}}),
    onGenerationContextUpdated: jest.fn(),
  } as any).generate_card_art_variations.execute!;
  return {run: (referenceBadge = "A1", view: "2:1 dimetric" | "front-facing" = "2:1 dimetric") => execute({
    brief: "a green sprite", referenceBadge, batchSize: 1, view, backgroundSource: "border"
  }, {} as any), release, appendArtSeries, enhance};
}

beforeEach(() => {
  jest.resetAllMocks();
});

test("a variation submits the source image and the locked sheet and registers the worker result", async () => {
  enqueue.mockResolvedValue({
    jobId: "job", status: "COMPLETED", urls: [], items: [{sha256: output, url: "/art/result.png", seed: 17, width: 48, height: 32, scale: 8}]
  });
  const {run, appendArtSeries, enhance} = fixture();
  await run("a1");
  expect(enhance).toHaveBeenCalledWith(expect.objectContaining({arguments: expect.objectContaining({model: "flux3-pixel", art_width: 64, art_height: 64})}));
  expect(submitArtPrompt).toHaveBeenCalledWith(expect.objectContaining({
    referenceArtHash: reference, styleSheetArtHash: sheet, projection: "iso_2to1",
    backgroundSource: "border", backgroundHex: "#ff00ff", modelUri: "models:/flux3-pixel/56"
  }), undefined, undefined, expect.any(Function), undefined);
  expect(appendArtSeries).toHaveBeenCalledWith("thread", [expect.objectContaining({sha256: output, width: 48, height: 32, scale: 8})]);
});

test("a locked style sheet alone keeps text generation on Flux", async () => {
  enqueue.mockResolvedValue({jobId: "job", status: "COMPLETED", urls: [], items: [{sha256: output, url: "/art/result.png", seed: 17}]});
  const {run, enhance} = fixture();
  await run("");
  expect(enhance).toHaveBeenCalledWith(expect.objectContaining({arguments: expect.objectContaining({model: "flux3-pixel"})}));
  expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({
    referenceArtHash: undefined, styleSheetArtHash: sheet, backgroundSource: "border"
  }), undefined, undefined, expect.any(Function), undefined);
});

test.each(["unknown reference", "missing worker", "empty result"])("%s cannot create a gallery asset", async failure => {
  enqueue.mockResolvedValue({jobId: "job", status: "COMPLETED", urls: []});
  if (failure === "missing worker") enqueue.mockRejectedValue(new Error("unavailable"));
  const {run, appendArtSeries, release} = fixture();
  await expect(run(failure === "unknown reference" ? "Z9" : "A1")).rejects.toThrow();
  expect(appendArtSeries).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(1);
});

test.each([
  [true, "front-facing", "2:1 dimetric", "iso_2to1"],
  [false, "front-facing", "front-facing", "orthogonal"],
  [false, "2:1 dimetric", "2:1 dimetric", "iso_2to1"],
] as const)("studio setting %s and tool view %s reach the prompt, worker and gallery", async (enabled, view, promptView, projection) => {
  enqueue.mockResolvedValue({jobId: "job", status: "COMPLETED", urls: [], items: [{sha256: output, url: "/art/result.png", seed: 17}]});
  const {run, enhance, appendArtSeries} = fixture(enabled);
  await run("A1", view);
  expect(enhance).toHaveBeenCalledWith(expect.objectContaining({arguments: expect.objectContaining({view: promptView})}));
  expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({projection}), undefined, undefined, expect.any(Function), undefined);
  expect(appendArtSeries).toHaveBeenCalledWith("thread", [expect.objectContaining({projection})]);
});

test("an unknown assignment badge does not write a broken sprite URL into a revision", async () => {
  const commitProjectPatch = jest.fn().mockResolvedValue({revision: {id: "bad"}});
  const tool = createAuthoringAgentTools({
    projectId: "project",
    getHeadState: async () => ({cardsMap: {}, generationContext: {badges: {}}}),
    gqlClient: {commitProjectPatch},
  } as any).upsert_cards;
  await expect(tool.execute!({summary: "Assign art", cards: [{cardKey: "unit", assignBadgeOrArtHash: "Z9"}]}, {} as any))
    .rejects.toThrow("Unknown art reference");
  expect(commitProjectPatch).not.toHaveBeenCalled();
});

test("assigning a different gallery sprite retires the previous editable source in the new revision", async () => {
  const {assignCardArt} = await import("../../lib/assigned-card-art");
  const previous = {
    cardKey: "unit", cardDesc: {name: "Unit", art: {sprite: {named: `/art/${reference}.png`, shadow: "Shadow"}}},
    artHash: reference, asepriteBase64: "previous-layers", asepriteUri: "previous.ase",
  };
  expect(assignCardArt(previous, reference).asepriteBase64).toBe("previous-layers");
  const assigned = assignCardArt(previous, output.toUpperCase());
  expect(assigned.artHash).toBe(output);
  expect(assigned.cardDesc.art?.sprite).toEqual({named: `/art/${output}.png`, shadow: "Shadow"});
  expect(assigned.asepriteBase64).toBeNull();
  expect(assigned.asepriteUri).toBeNull();
  expect(previous.asepriteBase64).toBe("previous-layers");
});

test("set generation keeps completed cards and resumes with the next unsaved card", async () => {
  const badges: Record<string, any> = {};
  const release = jest.fn();
  const acquireLease = jest.fn(async () => ({release}));
  const generate = createAuthoringAgentTools({
    projectId: "project", userSub: "artist", threadId: "thread", styleSheetReference: sheet,
    quotaManager: {acquireLease, recordUsage: jest.fn()},
    sandboxClient: {callInPodArtMcpTool: async ({arguments: args}: any) => ({enhancedPrompt: args.brief})},
    getHeadState: async () => ({cardsMap: {sun: {cardDesc: {name: "Sun"}}, moon: {cardDesc: {name: "Moon"}}},
      generationContext: {badges}}),
    gqlClient: {appendArtSeries: async (_thread: string, [item]: any[]) => {
      const badge = Object.keys(badges).length ? "B1" : "A1";
      badges[badge] = {...item, badge};
      return {allocated: [badges[badge]], nextContext: {badges}};
    }},
    onGenerationContextUpdated: jest.fn(),
  } as any).generate_card_set_art.execute!;
  const input = {cards: [{cardKey: "sun", brief: "Sun medallion"}, {cardKey: "moon", brief: "Moon pendant"}],
    view: "2:1 dimetric" as const, regenerate: false};
  const run = (cards = input.cards) => generate({...input, cards}, {} as any);

  await expect(run([input.cards[0], {cardKey: "missing", brief: "Missing"}])).rejects.toThrow("Unknown project card");
  await expect(run([input.cards[0], input.cards[0]])).rejects.toThrow("Duplicate card");
  expect(acquireLease).not.toHaveBeenCalled();

  const complete = (hash: string) => ({jobId: "job", status: "COMPLETED" as const, items: [{sha256: hash, url: `/art/${hash}.png`, seed: 17}], urls: []});
  enqueue.mockResolvedValueOnce(complete(reference)).mockRejectedValueOnce(new Error("worker stopped"))
    .mockResolvedValueOnce(complete(output));
  await expect(run()).resolves.toMatchObject({items: [{cardKey: "sun", badge: "A1"}], remainingCardKeys: ["moon"], error: "worker stopped"});
  await expect(run()).resolves.toMatchObject({items: [{cardKey: "sun", badge: "A1"}, {cardKey: "moon", badge: "B1"}], remainingCardKeys: []});
  expect(enqueue.mock.calls.map(([args]) => args.positiveText)).toEqual(["Sun medallion", "Moon pendant", "Moon pendant"].map(subject => expect.stringContaining(subject)));
  expect(enqueue.mock.calls.map(([, card]) => card)).toEqual(["sun", "moon", "moon"].map(cardKey => ({threadId: "thread", cardKey})));
  for (const [args] of enqueue.mock.calls) expect(args).toMatchObject({batchSize: 1, styleSheetArtHash: sheet, projection: "iso_2to1"});
  expect(release).toHaveBeenCalledTimes(3);
});

test.each(["SPELL", "HERO_POWER"])("routes %s artwork to the particle builder before any image job", async type => {
  const tools = createAuthoringAgentTools({getHeadState: async () => ({cardsMap: {
    spark: {cardKey: "spark", cardDesc: {type, name: "Spark"}}
  }})} as any);
  await expect(tools.generate_card_set_art.execute!({cards: [{cardKey:"spark"}], view: "front-facing", regenerate: false}, {} as any))
    .rejects.toThrow("build_spell_vfx for spark");
  await expect(tools.generate_card_art_variations.execute!({cardKey: "spark", brief: "A burst", batchSize: 1, view: "front-facing", backgroundSource: "border"}, {} as any))
    .rejects.toThrow("build_spell_vfx for spark");
  expect(enqueue).not.toHaveBeenCalled();
});


test("supplies private uploaded pixels directly to image generation", async () => {
  enqueue.mockResolvedValue({jobId: "job", status: "COMPLETED", urls: [], items: [{sha256: output, url: "/art/result.png", seed: 17}]});
  const bytes = Buffer.from("private pixels");
  const {run} = fixture(false, "data:image/png;base64," + bytes.toString("base64"));
  await run("");
  expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({styleSheetArtHash: undefined}), undefined, bytes, expect.any(Function), undefined);
});
