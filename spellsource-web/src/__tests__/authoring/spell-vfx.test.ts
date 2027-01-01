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

test("the editor runs the pixel fixer on saved animation pixels and returns its actual dimensions", async () => {
  const fs = await import("node:fs");
  const {KubernetesAuthoringSandboxClient} = await import("../../server/authoring/k8s-sandbox-client");
  const {SpellsourceToolCore} = await import("../../server/authoring/core/tool-core");
  const source = fs.readFileSync("skills/spellsource-art/assets/spell_arcane_missile.aseprite").toString("base64");
  const sandbox = new KubernetesAuthoringSandboxClient({userSub:"qa", projectId:"effects"});
  jest.spyOn(sandbox, "isKubernetesMode").mockReturnValue(false);
  const core = new SpellsourceToolCore({
    sandboxClient: sandbox, getHeadState: async () => ({cardsMap:{spell:{asepriteBase64:source}}}),
  } as any);
  const result = await core.editAsepriteAsset({cardKey:"spell", operation:"art_pixel_snap_and_fix", opArguments:{scale:2}});
  const diagnostics = result.structured.result as {inputSize:number[]; nativeSize:number[]};
  expect(diagnostics.nativeSize).toEqual(diagnostics.inputSize.map(value => value / 2));
  expect(result.media?.map(item => [item.width, item.height])).toEqual([diagnostics.nativeSize]);
});

test("the local compiler mixes Besprited and library tags, preserving actors without saving a preview", async () => {
  const fs = await import("node:fs");
  const {KubernetesAuthoringSandboxClient} = await import("../../server/authoring/k8s-sandbox-client");
  const {SpellsourceToolCore} = await import("../../server/authoring/core/tool-core");
  const native = await import("../../server/native-hand-worker");
  const render = jest.spyOn(native, "requestVfxFilmstrip").mockRejectedValue(new Error("Offline test"));
  const source = fs.readFileSync("skills/spellsource-art/assets/spell_arcane_missile.aseprite").toString("base64");
  const sandbox = new KubernetesAuthoringSandboxClient({userSub: "qa", projectId: "effects"});
  jest.spyOn(sandbox, "isKubernetesMode").mockReturnValue(false);
  const commit = jest.fn();
  const core = new SpellsourceToolCore({
    userSub: "qa", sandboxClient: sandbox, gqlClient: {commitProjectPatch: commit},
    getHeadState: async () => ({cardsMap: {spell: {cardDesc: {}}, anim: {asepriteBase64: source}}}),
  } as any);
  try {
    const result = await core.buildSpellVfx({
      cardKey: "spell", previewOnly: true, target: "Floating Eye", caster: "Bogling", durationSeconds: 0.8,
      clips: [{role: "head", animationCardKey: "anim", tag: "missile_bolt_head"},
              {role: "hit", referenceSheet: "spell_arcane_missile", tag: "missile_hit_burst"}],
    });
    expect(render).toHaveBeenCalledWith(expect.objectContaining({target: "Floating Eye", caster: "Bogling", fps: 60}));
    expect(result.structured.particleHierarchySpec).toMatchObject({
      root: {children: [{name: "Cast"}, {name: "Missile", spriteRenderer: {animatedSprites:
        [4, 5, 6, 7].map(frameIndex => ({frameIndex, assetPath: "inline://anim"}))}},
        {name: "Hit", particleSystem: {textureSheetAnimation: {sprites:
          [12, 13, 14, 15].map(frameIndex => ({frameIndex, assetPath: "inline://spell_arcane_missile"}))}}}]},
    });
    const chip = {role: "fragment", referenceSheet: "combat_fragments"} as const;
    await expect(core.buildSpellVfx({cardKey: "spell", previewOnly: true, clips: [chip]}))
      .rejects.toThrow("Choose a combat_fragments tag");
    const strike = await core.buildSpellVfx({
      cardKey: "spell", effectCategory: "IMPACT", previewOnly: true, fitActor: "Cat",
      clips: [{...chip, tag: "mint_cross"}],
    });
    expect(strike.structured.particleHierarchySpec).toMatchObject({
      root: {children: [{name: "Cinders", particleSystem: {
        main: {startSize: {constant: .16}, startLifetime: {constant: 3 / 12}},
        textureSheetAnimation: {sprites: [6, 7, 8].map(frameIndex => ({frameIndex, assetPath: "inline://combat_fragments"}))},
      }}]},
    });
    const defaultShot = await core.buildSpellVfx({cardKey: "spell", previewOnly: true});
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({durationSeconds: 1}));
    expect(defaultShot.structured.particleHierarchySpec).toMatchObject({
      root: {children: [{name: "Cast"}, {name: "Missile", spriteRenderer: {facingDirection: "Quadrant5"}}, {name: "Hit"}]},
    });
    await expect(core.buildSpellVfx({cardKey: "spell", previewOnly: true,
      clips: [{role: "wake", directional: true, animationCardKey: "anim"}],
    })).rejects.toThrow("Directional clips require the head role");
    const fitted = await core.buildSpellVfx({
      cardKey: "spell", previewOnly: true, referenceSheet: "status_frozen_ice",
      effectCategory: "BUFF_AURA", fitActor: "Cat", target: "Cat",
    });
    expect(fitted.structured.particleHierarchySpec).toMatchObject({
      effectCategory: "OngoingStatus",
      root: {particleSystem: {textureSheetAnimation: {sprites: [{frameIndex: 2}]}}},
    });
    await expect(core.buildSpellVfx({cardKey: "spell", previewOnly: true,
      clips: [{role: "head", pngUrl: "/api/authoring/uploads?owner=another&name=head.png"}],
    })).rejects.toThrow("Reference image unavailable");
    expect(commit).not.toHaveBeenCalled();
  } finally {
    render.mockRestore();
  }
});

test("private PNG grids reach the local builder and the HTTP preview keeps 60 Hz samples without the removal frame", async () => {
  const sharp = (await import("sharp")).default;
  const {KubernetesAuthoringSandboxClient} = await import("../../server/authoring/k8s-sandbox-client");
  const {SpellsourceToolCore} = await import("../../server/authoring/core/tool-core");
  const files = await import("../../server/authoring/user-files");
  const native = await import("../../server/native-hand-worker");
  const owner = "a9b72478-caa0-4ab5-9d19-2c4ad9ee400b";
  const name = "a".repeat(64) + "-effect-study.png";
  const source = await sharp({create: {width: 8, height: 4, channels: 4, background: "#00000000"}})
    .composite([{input: Buffer.from([255, 204, 20, 255]), raw: {width: 1, height: 1, channels: 4}, left: 1, top: 1}])
    .png().toBuffer();
  const poses = await Promise.all(["#bbccff", "#2288ff", "#ccffff", "#ffdd00"].map(background =>
    sharp({create: {width: 8, height: 4, channels: 4, background}}).png().toBuffer()));
  const uploads = new Map<string, Buffer>();
  const get = jest.fn().mockResolvedValue({bytes: source});
  const store = jest.spyOn(files, "userUploadStore").mockReturnValue({
    get, put: async (filename: string, bytes: Buffer) => {
      uploads.set(filename, bytes);
      return {name: "b".repeat(64) + "-" + filename};
    }, close: jest.fn(),
  } as any);
  const render = jest.spyOn(native, "requestVfxFilmstrip").mockResolvedValue({
    ok: true, width: 32, height: 20, panelWidth: 8, panelHeight: 4,
    filmstripBase64Png: poses[0].toString("base64"),
    metrics: {
      effectToActorSizeRatio: 1, texelToScreenRatio: 1, peakActiveParticles: 1, peakOccupiedPixels: 1,
      peakOccupiedPixelPct: 3, visibleFrames: 3, visibleFlightFrames: 0, apparentVelocityPxPerSec: 0,
      totalFlightTravelPx: 0, afterEndOccupiedPixels: 0, warnings: ["actor_obscured"],
    },
    frames: ["apply", "loop", "refresh", "removed"].map((phase, i) => ({
      phase, ms: Math.round(i * 1000 / 60), activeParticles: 1, occupiedPixels: 1, occupiedPixelPct: 3,
      effectToActorSizeRatio: 1, inFilmstrip: true, base64Png: poses[i].toString("base64"),
    })),
  });
  try {
    const sandbox = new KubernetesAuthoringSandboxClient({userSub: owner, projectId: "effects"});
    jest.spyOn(sandbox, "isKubernetesMode").mockReturnValue(false);
    const core = new SpellsourceToolCore({
      userSub: owner, sandboxClient: sandbox, getHeadState: async () => ({cardsMap: {spell: {cardDesc: {}}}}),
    } as any);
    const build = (user: string) => core.buildSpellVfx({
      cardKey: "spell", effectCategory: "BUFF_AURA", previewOnly: true,
      clips: [{role: "aura", pngUrl: "/api/authoring/uploads?owner=" + user + "&name=" + name, columns: 2}],
    });
    await expect(build("b" + owner.slice(1))).rejects.toThrow("Reference image unavailable");
    expect(get).not.toHaveBeenCalled();
    const result = await build(owner);
    expect(get).toHaveBeenCalledWith(name);
    expect(result.structured.particleHierarchySpec).toMatchObject({
      inlineTextures: [{gridCols: 2, gridRows: 1, pixelsPerUnit: 50}],
      root: {particleSystem: {main: {startSize: {constant: 4 / 50}}}},
    });
    expect(result.structured.vfxPreview).toMatchObject({critique: [expect.stringContaining("face and torso")]});
    const webp = uploads.get("spell-vfx-preview.webp");
    expect(webp).toBeDefined();
    expect(await sharp(webp, {animated: true}).metadata()).toMatchObject({
      pages: 2, pageHeight: 4, delay: [17, 16],
    });
  } finally {
    render.mockRestore();
    store.mockRestore();
  }
});

test("luauScript compiles ABI v2 hero-specific choreography and procedural 50-PPU sprite strips into bytecodeB64 and rejects invalid Luau", async () => {
  const sharp = (await import("sharp")).default;
  const {KubernetesAuthoringSandboxClient} = await import("../../server/authoring/k8s-sandbox-client");
  const {SpellsourceToolCore} = await import("../../server/authoring/core/tool-core");
  const native = await import("../../server/native-hand-worker");
  const render = jest.spyOn(native, "requestVfxFilmstrip").mockRejectedValue(new Error("Offline test"));
  const sandbox = new KubernetesAuthoringSandboxClient({userSub: "qa", projectId: "effects"});
  jest.spyOn(sandbox, "isKubernetesMode").mockReturnValue(false);
  const core = new SpellsourceToolCore({
    userSub: "qa",
    sandboxClient: sandbox,
    getHeadState: async () => ({cardsMap: {spell_qt_throw_shoes: {cardDesc: {}}}}),
  } as any);

  try {
    const result = await core.buildSpellVfx({
      cardKey: "spell_qt_throw_shoes",
      previewOnly: true,
      luauScript: {
        seed: 2166,
        source: `
          return {
            cast = function(evt, fx)
              fx.play_anim("source", "Cast", false)
              fx.punch_scale("source", -0.10, 0.14, 0.20)
            end,
            impact = function(evt, fx)
              if evt.target.is_hero and evt.target.card_id == "hero_president_bush" then
                fx.play_anim("target", "DodgeShoe", false)
                fx.move_arc_px("target", 6, 0, 4, 0.28, "out_back", true)
                fx.set_outline("target", "#FFD84DFF", 0.45, 8.0)
              else
                fx.play_anim("target", "Hit", false)
                fx.flash_color("target", "#FF5252FF", 0.18, 0.85)
                fx.shake_px("target", 3, 1, 0.24, 24)
              end
            end,
          }
        `,
        proceduralSprites: [
          {
            name: "luau_thrown_shoe",
            width: 16,
            height: 16,
            frameCount: 4,
            seed: 99,
            source: `
              return function(frame_idx, total)
                local b = frame_idx % 2
                canvas.ellipse("front", 8, 6 + b, 4, 2, 148, 78, 42, 255, true)
                canvas.circle("front", 7, 9 + b, 2, 210, 124, 72, 255, true)
                canvas.outline_layer("front", "contour", 24, 18, 32, 255, 4)
              end
            `,
          },
        ],
      },
    });

    const spec = result.structured.particleHierarchySpec as unknown as {
      inlineTextures: Array<{name: string; base64Png: string; gridCols: number; gridRows: number; pixelsPerUnit: number}>;
      luauScript: {
        apiVersion: number;
        bytecodeB64: string;
        proceduralSprites: Array<{name: string; bytecodeB64: string; frameCount: number}>;
      };
    };

    expect(spec.luauScript.apiVersion).toBe(2);
    expect(spec.luauScript.bytecodeB64.length).toBeGreaterThan(32);
    expect(spec.luauScript.proceduralSprites).toHaveLength(1);
    expect(spec.luauScript.proceduralSprites[0].name).toBe("luau_thrown_shoe");
    expect(spec.luauScript.proceduralSprites[0].bytecodeB64.length).toBeGreaterThan(32);

    const shoeSheet = spec.inlineTextures.find((s) => s.name === "luau_thrown_shoe");
    expect(shoeSheet).toBeDefined();
    expect(shoeSheet).toMatchObject({gridCols: 4, gridRows: 1, pixelsPerUnit: 50});
    const meta = await sharp(Buffer.from(shoeSheet!.base64Png, "base64")).metadata();
    expect(meta).toMatchObject({width: 64, height: 16, channels: 4});

    // Invalid syntax or invalid fx slot must fail fast during authoring validation
    await expect(
      core.buildSpellVfx({
        cardKey: "spell_qt_throw_shoes",
        previewOnly: true,
        luauScript: {
          source: "return { impact = function(evt, fx) fx.play_anim('invalid_slot_xyz', 'Hit') end }",
        },
      })
    ).rejects.toThrow(/Luau VFX choreography script failed validation/i);
  } finally {
    render.mockRestore();
  }
});

test("Luau plan validation covers launch and cast as well as impact", async () => {
  const {compileLuauVfxScript} = await import("../../server/authoring/luau-vfx-compiler");
  const source = `return {
    plan_launch=function(ctx,p)
      for _,v in ipairs(ctx.targets) do
        local a,b=ctx.source.cast,v.torso
        p:contact(v,p:flight("Missile",a,a,b,b,ctx.release_tick,6))
      end
    end
  }`;
  const {compiled}=await compileLuauVfxScript({apiVersion:3,source});
  expect(compiled.apiVersion).toBe(3);
  expect(compiled.bytecodeB64).toBeTruthy();
  await expect(compileLuauVfxScript({apiVersion:3,source:"return { launch=function() end }"})).rejects.toThrow(/hook/i);
  await expect(compileLuauVfxScript({source:"return {cast=function() error('bad cast') end}"})).rejects.toThrow(/bad cast/i);
  await expect(compileLuauVfxScript({source:"return {impact=function(e,fx) for i=1,33 do fx.play_anim('target','Hit') end end}"})).rejects.toThrow(/budget/i);
});

test("Ember Recall checks the active branch, emitter and clip names before saving", async () => {
  const { compileLuauVfxScript } = await import("../../server/authoring/luau-vfx-compiler");
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("skills/spellsource-art/references/ember-recall.luau", "utf8");
  const art = readFileSync("skills/spellsource-art/references/ember-cels.luau", "utf8");
  const plan = {
    apiVersion: 3 as const, source,
    proceduralSprites: [{ name: "Ember", width: 9, height: 9, frameCount: 4, source: art }],
  };
  const spec = {
    schemaVersion: "1.0" as const, effectCategory: "SpellVfx" as const,
    inlineTextures: [{ name: "pixel_sigil", gridCols: 3, gridRows: 1, base64Png: "", pixelsPerUnit: 50 as const }],
    root: {name: "Spell", children: [
      ...["Cast", "Missile", "Hit"].map(role => ({ name: role, missileView: {enabled: true, role} })),
      { name: "Sparks", particleSystem: {} },
    ]},
  };
  const { compiled, generatedInlineTextures } = await compileLuauVfxScript(plan, spec);
  expect(compiled.bytecodeB64).toBeTruthy();
  expect(generatedInlineTextures[0]).toMatchObject({ name: "Ember", gridCols: 4, pixelsPerUnit: 50, framesPerSecond: 12 });
  await expect(compileLuauVfxScript({ ...plan, source: source.replace('"Sparks"', '"Missing"') }, spec))
    .rejects.toThrow(/emitter "Missing"/);
  await expect(compileLuauVfxScript(plan, { ...spec, inlineTextures: [] })).rejects.toThrow(/clip "pixel_sigil"/);
  await expect(compileLuauVfxScript(plan, { ...spec, effectCategory: "OngoingStatus" })).rejects.toThrow(/plan_status/);
  await expect(compileLuauVfxScript({ apiVersion: 3, bytecodeB64: "AA==" })).rejects.toThrow(/source/);
});

test("agent can check a static mask companion separately from an animated aura", async () => {
  const {SpellsourceToolCore} = await import("../../server/authoring/core/tool-core");
  const commit = jest.fn().mockResolvedValue({ok:true, revision:{id:"with-status"}});
  const core = new SpellsourceToolCore({
    getHeadState: async () => ({cardsMap: {web: {cardDesc: {art:{statusVisualJson:'{"outline":"blue"}',sprite:{named:"Spider"}}}}}}),
    gqlClient: {commitProjectPatch:commit},
  } as any);
  const input = {cardKey:"web", statusCompanion:{source:'assert(canvas.is_ink(3, 3))'}};
  const out = await core.buildSpellVfx({...input, validateOnly: true});
  expect(out.structured).toMatchObject({luauValidation:{programs:[{name:"Status", coverage:{hits:{"1":2}}}]}});
  await core.buildSpellVfx({...input,previewOnly:true});
  expect(commit).not.toHaveBeenCalled();
  const result = await core.buildSpellVfx(input);
  expect(result.structured).toMatchObject({status:"COMMITTED", revisionId:"with-status"});
  const art = commit.mock.calls[0][0].patches[0].value.cardDesc.art;
  expect(art.sprite.named).toBe("Spider");
  expect(JSON.parse(art.statusVisualJson)).toMatchObject({
    outline:"blue", luauCompanion:{source: input.statusCompanion.source, bytecodeB64:expect.any(String)},
  });
});

test.each(["classic-arc", "ember-recall", "rim-light"] as const)("agent can lint %s and edit its sources without rendering or saving", async luauPreset => {
  const { SpellsourceToolCore } = await import("../../server/authoring/core/tool-core");
  const commit = jest.fn();
  const core = new SpellsourceToolCore({
    getHeadState: async () => ({cardsMap:{fireball:{cardDesc:{}}}, headRevisionId:"r"}),
    gqlClient: {commitProjectPatch:commit},
  } as any);
  const status = luauPreset === "rim-light";
  const out = await core.buildSpellVfx({
    cardKey: "fireball", luauPreset, validateOnly: true,
    effectCategory: status ? "BUFF_AURA" : "PROJECTILE",
    hierarchySpecOverride: {
      schemaVersion: "1.0", effectCategory: status ? "OngoingStatus" : "SpellVfx",
      inlineTextures: [{name:"pixel_sigil"}],
      root: {name:"Spell", children:[
        ...["Cast","Missile","Hit"].map(role=>({name:role,missileView:{role,enabled:true}})),
        {name:"Sparks",particleSystem:{}},
      ]},
    },
  });
  const structured = out.structured as any;
  expect(structured.luauScript.source).toContain(status ? "plan_status" : "plan_launch");
  expect(structured.luauValidation.programs[0].coverage.total).toBeGreaterThan(0);
  expect(structured.luauValidation.programs).toHaveLength(luauPreset === "classic-arc" ? 1 : 2);
  expect(commit).not.toHaveBeenCalled();
});

test("a workspace study binds the reviewed bytes, rechecks source and never reads outside the owner artifacts", async () => {
  const {SpellsourceToolCore} = await import("../../server/authoring/core/tool-core");
  const files = await import("../../server/authoring/user-files");
  const status = {schemaVersion:"1.0", effectCategory:"OngoingStatus", root:{name:"test"}, inlineTextures:[],
    luauScript:{apiVersion:3, source:"return {plan_status = function(ctx, p) end}", bytecodeB64:"discard"}};
  const getArtifact = jest.fn().mockResolvedValue({bytes:Buffer.from(JSON.stringify(status))});
  const close = jest.fn();
  const store = jest.spyOn(files, "userUploadStore").mockReturnValue({getArtifact, close} as any);
  const commit = jest.fn();
  const core = new SpellsourceToolCore({
    userSub:"alice", accessToken:"seat", getHeadState:async () => ({cardsMap:{spell:{cardDesc:{}}}}),
    gqlClient:{commitProjectPatch:commit},
  } as any);
  const args = {cardKey:"spell", hierarchyPath:"/workspace/artifacts/one/effect.json", effectCategory:"BUFF_AURA" as const};
  try {
    await expect(core.buildSpellVfx({...args, hierarchyPath:"/workspace/artifacts/../secret.json"})).rejects.toThrow();
    await expect(core.buildSpellVfx({...args, hierarchySpecOverride:status})).rejects.toThrow(/Choose one/);
    expect(store).not.toHaveBeenCalled();
    const out = (await core.buildSpellVfx({...args, validateOnly:true})).structured as any;
    expect(out.hierarchySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(out.luauValidation.hooks).toContain("plan_status");
    expect(store).toHaveBeenCalledWith("alice", "seat");
    expect(getArtifact).toHaveBeenCalledWith("one/effect.json");
    expect(close).toHaveBeenCalledTimes(1);
    const invalid = {...status, luauScript:{...status.luauScript, source:"return {"}};
    getArtifact.mockResolvedValue({bytes:Buffer.from(JSON.stringify(invalid))});
    await expect(core.buildSpellVfx({...args, hierarchySha256:out.hierarchySha256})).rejects.toThrow(/changed/);
    await expect(core.buildSpellVfx(args)).rejects.toThrow(/Luau/);
    expect(commit).not.toHaveBeenCalled();
  } finally {
    store.mockRestore();
  }
});

test("workspace vision delivers PNGs with stdout in both invocation formats and rejects traversal", async () => {
  const {SpellsourceToolCore} = await import("../../server/authoring/core/tool-core");
  const {formatToolResultForModel} = await import("../../server/authoring/tools");
  const files = await import("../../server/authoring/user-files");
  const sharp = (await import("sharp")).default;
  const bytes = await sharp({create:{width:5,height:5,channels:4,background:"#dd4411"}}).png().toBuffer();
  const getArtifact = jest.fn().mockResolvedValueOnce({bytes}).mockResolvedValueOnce({bytes:Buffer.from("no image")});
  const store = jest.spyOn(files, "userUploadStore").mockReturnValue({getArtifact, close:jest.fn()} as any);
  const runWorkspacePython = jest.fn().mockResolvedValue({exitCode:0,output:"20/20",timedOut:false});
  const core = new SpellsourceToolCore({userSub:"alice",sandboxClient:{runWorkspacePython}} as any);
  try {
    await expect(core.runWorkspacePython({code:"pass", inspectPng:["/workspace/artifacts/../file.png"]})).rejects.toThrow();
    expect(runWorkspacePython).not.toHaveBeenCalled();
    const output = await core.runWorkspacePython({code:"pass",inspectPng:["/workspace/artifacts/a.png","/workspace/artifacts/b.png"]});
    expect(output.structured.inspected).toEqual(["/workspace/artifacts/a.png"]);
    expect(output.structured.warnings).toHaveLength(1);
    const raw = {...output.structured,media:output.media};
    const formatted = formatToolResultForModel(raw);
    expect(formatted).toEqual(formatToolResultForModel({output:raw}));
    expect(formatted.value).toMatchObject([{text:expect.stringContaining("20/20")},{type:"file",data:{data:bytes.toString("base64")}}]);
    const compact = formatToolResultForModel({hierarchyPath:"/workspace/artifacts/v.json",particleHierarchySpec:{marker:"huge"}});
    expect(compact.value).toContain("v.json");
    expect(compact.value).not.toContain("huge");
  } finally {
    store.mockRestore();
  }
});

test("a catalogue battlefield preview checks the exact private artifact, without needing or mutating a draft",async()=>{
  const {SpellsourceToolCore} = await import("../../server/authoring/core/tool-core");
  const files = await import("../../server/authoring/user-files");
  const catalogue = await import("../../server/public-catalogue-card");
  const {createHash}=await import("node:crypto");
  const bytes=Buffer.from(JSON.stringify({schemaVersion:"1.0",root:{name:"spell_coin_toss"},effectCategory:"SpellVfx",
    inlineTextures:[],luauScript:{apiVersion:3,source:"return {plan_launch=function(ctx,p) p:contact(ctx.targets[1],3) end}"}}));
  const getArtifact=jest.fn().mockResolvedValue({bytes});
  const store=jest.spyOn(files,"userUploadStore").mockReturnValue({getArtifact,close:jest.fn()} as any);
  const cards=jest.spyOn(catalogue,"getPublicCatalogue").mockResolvedValue(new Map([
    ["spell_coin_toss",{id:"spell_coin_toss",type:"SPELL",name:"Coin Toss",baseManaCost:1}],["hero",{id:"hero",type:"HERO"}],["unit",{id:"unit",type:"MINION"}],
  ]));
  const commit=jest.fn();
  const core=new SpellsourceToolCore({userSub:"alice",accessToken:"seat",getHeadState:async()=>({cardsMap:{}}),gqlClient:{commitProjectPatch:commit}} as any);
  const seat={heroCardId:"hero",hp:25,mana:5,maxMana:5};
  const args={previewOnly:true,cardKey:"spell_coin_toss",hierarchyPath:"/workspace/artifacts/one/effect.json",
    hierarchySha256:createHash("sha256").update(bytes).digest("hex"),battlefieldStudy:{turn:9,
      player0:{...seat,handCardIds:[],boardMinions:[]},player1:{...seat,handCount:3,boardMinions:[{cardId:"unit"}]},
      targets:[{player:1 as const,index:0}]}};
  try {
    await expect(core.buildSpellVfx({...args,previewOnly:false})).rejects.toThrow(/previewOnly/);
    await expect(core.buildSpellVfx({...args,hierarchySha256:undefined})).rejects.toThrow(/hierarchySha256/);
    await expect(core.buildSpellVfx({...args,hierarchySha256:"a".repeat(64)})).rejects.toThrow(/changed/);
    const result=await core.buildSpellVfx(args);
    expect(result.structured).toMatchObject({kind:"data-vfxPreview",previewOnly:true,
      battlefieldStudy:{targetIds:[30],source:{name:"Coin Toss"}},
      particleHierarchySpec:{luauScript:{bytecodeB64:expect.any(String)}}});
    expect(result.structured).not.toHaveProperty("vfxPreview");
    expect(commit).not.toHaveBeenCalled();
  } finally {store.mockRestore();cards.mockRestore();}
});

test("a physical attack offers one Unity turn without an art artifact or a commit", async () => {
  const {SpellsourceToolCore} = await import("../../server/authoring/core/tool-core");
  const catalogue = await import("../../server/public-catalogue-card");
  const cards = jest.spyOn(catalogue,"getPublicCatalogue").mockResolvedValue(new Map([
    ["hero",{id:"hero",type:"HERO"}],["guard",{id:"guard",type:"MINION",baseAttack:2,baseHp:3}],
  ]));
  const commit = jest.fn();
  const core = new SpellsourceToolCore({userSub:"alice",accessToken:"seat",getHeadState:async()=>({cardsMap:{}}),
    gqlClient:{commitProjectPatch:commit}} as any);
  const team = {heroCardId:"hero",hp:20,mana:5,maxMana:6,boardMinions:[{cardId:"guard"}]};
  const args = {cardKey:"guard",previewOnly:true,battlefieldStudy:{turn:11, action:"attack" as const,attackerIndex:0,
    player0:{...team,handCardIds:[]},player1:{...team,handCount:2},targets:[{player:1 as const,index:0}]}};
  try {
    await expect(core.buildSpellVfx({...args,previewOnly:false})).rejects.toThrow(/previewOnly/);
    const result = await core.buildSpellVfx(args);
    expect(result.structured).toMatchObject({kind:"data-vfxPreview",previewOnly:true,
      battlefieldStudy:{action:"attack",attackerIndex:0,source:{cardId:"guard"},targetIds:[30]}});
    expect(result.structured).not.toHaveProperty("particleHierarchySpec");
    expect(commit).not.toHaveBeenCalled();
  } finally {cards.mockRestore();}
});

test("spell art completeness rules, hasVfx project summary, and warm VFX renderer priority + caching + cardDesc attachment", async () => {
  const { AUTHORING_SYSTEM_PROMPT, buildDeterministicProjectSummary } = await import(
    "../../server/authoring/tools"
  );
  const { SpellsourceToolCore } = await import("../../server/authoring/core/tool-core");
  const native = await import("../../server/native-hand-worker");

  const spellArt = AUTHORING_SYSTEM_PROMPT.split("\n").find(line => line.includes("run_comfy_workflow"));
  expect(spellArt).toContain("build_spell_vfx");
  expect(spellArt).toMatch(/illustration.*cast.*inline Unity preview.*each spell/);
  expect(spellArt).toMatch(/batches.*illustration choices/);
  expect(spellArt).toContain("illustration only");

  const summary = JSON.parse(
    buildDeterministicProjectSummary({
      id: "proj-sitcom",
      title: "Sitcom",
      scope: "HERO_CLASS_OR_SET",
      headRevisionId: "rev-1",
      headRevision: {
        cardsMap: {
          spell_sitcom_box_of_donuts: {
            cardKey: "spell_sitcom_box_of_donuts",
            cardDesc: {
              name: "Box of Donuts",
              type: "SPELL",
              baseManaCost: 1,
              heroClass: "ANY",
              rarity: "COMMON",
              description: "Choose a friendly unit. Restore 3 Health to its neighbors.",
              targetSelection: "FRIENDLY_MINIONS",
              art: { cardSprite: { named: "/art/abc.png" } },
            },
          },
          spell_sitcom_babka: {
            cardKey: "spell_sitcom_babka",
            cardDesc: {
              name: "Babka",
              type: "SPELL",
              baseManaCost: 2,
              heroClass: "ANY",
              rarity: "COMMON",
              description: "Restore 4 Health.",
              art: {
                cardSprite: { named: "/art/def.png" },
                particleHierarchyJson: "{\"schemaVersion\":\"1.0\"}",
              },
            },
          },
        },
      },
    })
  );

  expect(summary.cards).toEqual([
    expect.objectContaining({ cardKey: "spell_sitcom_babka", hasArt: true, hasVfx: true }),
    expect.objectContaining({ cardKey: "spell_sitcom_box_of_donuts", hasArt: true, hasVfx: false }),
  ]);

  const inPodSpy = jest.fn();
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR42mP8z8AARAwMjDAGACXBAf8c9b4LAAAAAElFTkSuQmCC",
    "base64"
  ).toString("base64");
  const warmSpy = jest.spyOn(native, "requestVfxFilmstrip").mockResolvedValue({
    ok: true,
    renderer: "unity-headless",
    width: 16,
    height: 8,
    panelWidth: 8,
    panelHeight: 8,
    columns: 2,
    rows: 1,
    durationSeconds: 0.8,
    filmstripBase64Png: tinyPng,
    metrics: {
      visibleFlightFrames: 4,
      playback: "hierarchy",
      warnings: [],
    } as any,
  });
  const handSpy = jest.spyOn(native, "requestHandPng").mockRejectedValue(new Error("skip hand png"));

  try {
    const cardEntry = {
      cardKey: "spell_sitcom_box_of_donuts",
      cardDesc: {
        id: "spell_sitcom_box_of_donuts",
        name: "Box of Donuts",
        type: "SPELL",
        baseManaCost: 1,
        heroClass: "ANY",
        rarity: "COMMON",
        description: "Choose a friendly unit. Restore 3 Health to its neighbors.",
        targetSelection: "FRIENDLY_MINIONS",
        fileFormatVersion: 1,
      },
    };
    const core = new SpellsourceToolCore({
      userSub: "user-vfx-fast",
      projectId: "proj-vfx-fast",
      threadId: "thread-vfx-fast",
      gqlClient: {
        commitProjectPatch: jest.fn(async () => ({
          ok: true,
          revision: { id: "rev-2" },
        })),
      } as any,
      sandboxClient: {
        isKubernetesMode: () => true,
        renderInPodVfxFilmstrip: inPodSpy,
      } as any,
      quotaManager: {} as any,
      getHeadState: async () => ({
        headRevisionId: "rev-1",
        cardsMap: { spell_sitcom_box_of_donuts: cardEntry as any },
        testsMap: {},
        generationContext: { nextSeriesIndex: 0, badges: {} },
      }),
      onGenerationContextUpdated: async () => {},
    });

    const specOverride = {
      schemaVersion: "1.0" as const,
      effectCategory: "SpellVfx" as const,
      inlineTextures: [],
      root: { name: "spell_sitcom_box_of_donuts", children: [] },
    };

    // 1. previewOnly: true uses warm requestVfxFilmstrip directly without waiting 45s on cold in-pod render
    const previewRes = await core.buildSpellVfx({
      cardKey: "spell_sitcom_box_of_donuts",
      effectCategory: "PROJECTILE",
      durationSeconds: 0.8,
      hierarchySpecOverride: specOverride,
      previewOnly: true,
    });
    expect(warmSpy).toHaveBeenCalledTimes(1);
    expect(inPodSpy).not.toHaveBeenCalled();
    expect((previewRes.structured as any).cardDesc?.targetSelection).toBe("FRIENDLY_MINIONS");

    // 2. Subsequent previewOnly: false attach reuses cached render (0 extra Unity renders) and includes cardDesc!
    const attachRes = await core.buildSpellVfx({
      cardKey: "spell_sitcom_box_of_donuts",
      effectCategory: "PROJECTILE",
      durationSeconds: 0.8,
      hierarchySpecOverride: specOverride,
      previewOnly: false,
    });
    expect(warmSpy).toHaveBeenCalledTimes(1);
    expect(inPodSpy).not.toHaveBeenCalled();
    expect((attachRes.structured as any).kind).toBe("data-webglCommand");
    expect((attachRes.structured as any).cardDesc?.targetSelection).toBe("FRIENDLY_MINIONS");
  } finally {
    warmSpy.mockRestore();
    handSpy.mockRestore();
  }
});
