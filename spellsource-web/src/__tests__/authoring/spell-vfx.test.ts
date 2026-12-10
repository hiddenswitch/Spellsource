import { createAuthoringAgentTools } from "../../server/authoring/tools";

jest.mock("ai", () => ({ tool: (definition: unknown) => definition }));
jest.mock("../../pages/api/art/generate", () => ({}));

const hierarchy = { schemaVersion: "1.0", root: { name: "fireball" } };
function fixture(ok: boolean) {
  const compile = jest.fn().mockResolvedValue({
    embeddedAsepriteCount: 1,
    particleHierarchySpec: hierarchy,
    particleHierarchyJson: JSON.stringify(hierarchy),
  });
  const commit = jest.fn().mockResolvedValue(ok ? { ok, revision: { id: "updated" } } : { ok, conflict: {} });
  const notify = jest.fn();
  const execute = createAuthoringAgentTools({
    projectId: "project",
    sandboxClient: { callInPodArtMcpTool: compile },
    gqlClient: { commitProjectPatch: commit },
    getHeadState: async () => ({
      cardsMap: { fireball: { cardDesc: {} }, sparks: { asepriteBase64: "source" } },
      headRevisionId: "initial",
    }),
    onRevisionProduced: notify,
  } as any).build_spell_vfx.execute!;
  const run = (animationCardKey = "sparks", effectCategory: "PROJECTILE" | "IMPACT" = "PROJECTILE") => execute({
    cardKey: "fireball", animationCardKey, effectCategory,
    durationSeconds: 0.8, colorStopsHex: ["#ffffff"],
  }, {} as any);
  return { compile, commit, notify, run };
}

test("the selected project animation reaches the compiler and the committed effect reaches preview", async () => {
  const { compile, commit, notify, run } = fixture(true);
  await expect(run()).resolves.toMatchObject({ webglCommand: { particleHierarchyJson: JSON.stringify(hierarchy) } });
  expect(compile.mock.calls[0][0].arguments.sprites).toEqual([{ name: "sparks", aseprite_base64: "source" }]);
  expect(commit.mock.calls[0][0].patches[0].value.cardDesc.art.particleHierarchyJson).toBe(JSON.stringify(hierarchy));
  expect(notify).toHaveBeenCalledWith("updated");
});

test("a missing source or conflicted project revision cannot produce a success preview", async () => {
  const { compile, commit, notify, run } = fixture(false);
  await expect(run("missing")).rejects.toThrow("No saved Aseprite animation");
  expect(compile).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  await expect(run()).resolves.toMatchObject({ status: "CONFLICT" });
  expect(notify).not.toHaveBeenCalled();
});

test("an impact spell saves a timed burst that plays without a missile event", async () => {
  const { compile, commit, run } = fixture(true);
  const stages = { ...hierarchy, root: { name: "spell", children: [
    { name: "Missile" }, { name: "Hit", missileView: { enabled: true },
      particleSystem: { main: { startLifetime: { mode: "Constant" } }, emission: { burstCount: 12 } } },
  ] } };
  compile.mockResolvedValue({ embeddedAsepriteCount: 1, particleHierarchySpec: stages, particleHierarchyJson: JSON.stringify(stages) });
  await run("sparks", "IMPACT");
  const art = commit.mock.calls[0][0].patches[0].value.cardDesc.art;
  expect(JSON.parse(art.particleHierarchyJson).root).toMatchObject({
    name: "fireball", missileView: null, particleSystem: { main: { duration: 0.8, loop: false,
      startLifetime: { constant: 0.8, constantMax: 0.8 } }, emission: { burstCount: 12 } },
  });
});
