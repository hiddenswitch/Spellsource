import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import ParticleTimelineEditor, {
  bindInlineSpriteSheetToHierarchy,
  buildPresetParticleHierarchy,
  quantizeMotionTime,
  simulateParticlePreviewAtTime,
  SPELL_VFX_PRESETS,
  validateParticleHierarchyJson,
} from "../../components/authoring/ParticleTimelineEditor";
import RogueEncounterBuilder, {
  adjustDeckCardCopies,
  buildEncounterScalingCardEntry,
  createBossHeroCardEntry,
  createBossSkillCardEntry,
  createEquipmentTreasureCardEntry,
  createRogueChoiceCardEntry,
} from "../../components/authoring/RogueEncounterBuilder";
import type {
  CardsMap,
  InlineSpriteSheetSpec,
  RogueEncounterSpec,
} from "../../lib/authoring-types";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let canvasGetContextSpy: jest.SpyInstance | null = null;

beforeEach(() => {
  canvasGetContextSpy = jest
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(
      (() => ({
        imageSmoothingEnabled: false,
        fillStyle: "#000",
        strokeStyle: "#000",
        lineWidth: 1,
        globalAlpha: 1,
        font: "10px monospace",
        fillRect: jest.fn(),
        strokeRect: jest.fn(),
        beginPath: jest.fn(),
        closePath: jest.fn(),
        moveTo: jest.fn(),
        lineTo: jest.fn(),
        stroke: jest.fn(),
        fill: jest.fn(),
        fillText: jest.fn(),
      })) as unknown as typeof HTMLCanvasElement.prototype.getContext
    );
});

afterEach(() => {
  canvasGetContextSpy?.mockRestore();
  canvasGetContextSpy = null;
});

describe("ParticleTimelineEditor — ParticleHierarchySpec v1.0 & 12 FPS artwork and 60 FPS motion (#1963)", () => {
  test.each(SPELL_VFX_PRESETS.map((p) => p.id))(
    "preset '%s' emits valid ParticleHierarchySpec v1.0 JSON with 50 PPU textures and Fixed stepped gradients",
    (presetId) => {
      const spec = buildPresetParticleHierarchy(presetId);
      const json = JSON.stringify(spec, null, 2);
      const check = validateParticleHierarchyJson(json);

      expect(check.valid).toBe(true);
      expect(check.errors).toEqual([]);
      expect(spec.schemaVersion).toBe("1.0");
      expect(spec.inlineTextures.length).toBeGreaterThanOrEqual(1);
      for (const tex of spec.inlineTextures) {
        expect(tex.pixelsPerUnit).toBe(50);
        expect(tex.framesPerSecond).toBe(12);
        expect(tex.base64Png.length).toBeGreaterThan(20);
      }

      for (const child of spec.root.children) {
        expect(child.particleSystem?.main.startColor.gradientMode).toBe("Fixed");
        expect(child.particleSystem?.colorOverLifetime.color.gradientMode).toBe("Fixed");
        expect(child.particleSystem?.textureSheetAnimation.framesPerSecond).toBe(12);
      }
    }
  );

  test("validator rejects smooth Blend gradients, non-50 PPU inline textures, and malformed schemaVersion", () => {
    const broken = buildPresetParticleHierarchy("ember_fireball");
    (broken.inlineTextures[0] as unknown as Record<string, unknown>).pixelsPerUnit = 100;
    (
      broken.root.children[0].particleSystem!.colorOverLifetime.color as unknown as Record<
        string,
        unknown
      >
    ).gradientMode = "Blend";

    const result = validateParticleHierarchyJson(JSON.stringify(broken));
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toMatch(/pixelsPerUnit(: 50| === 50)/);
    expect(result.errors.join(" ")).toMatch(/gradientMode must be "Fixed"/);
  });

  test("binds exported 50-PPU InlineSpriteSheetSpec into inlineTextures and simulates 60 FPS timeline steps", () => {
    const base = buildPresetParticleHierarchy("frost_lance");
    const sheet: InlineSpriteSheetSpec = {
      name: "frost_bolt_sheet",
      base64Png: "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAAXNSR0IArs4c6Q==",
      gridCols: 2,
      gridRows: 2,
      frameCount: 4,
      fps: 12,
      pixelsPerUnit: 50,
      pivotX: 0.5,
      pivotY: 0.5,
    };

    const bound = bindInlineSpriteSheetToHierarchy(base, sheet);
    expect(bound.inlineTextures.some((t) => t.name === "frost_bolt_sheet")).toBe(true);
    const missileNode = bound.root.children.find((n) => n.name === "Missile")!;
    expect(missileNode.particleSystem?.textureSheetAnimation.sprites).toHaveLength(4);
    expect(missileNode.particleSystem?.textureSheetAnimation.sprites[0].assetPath).toBe(
      "inline://frost_bolt_sheet"
    );

    expect(quantizeMotionTime(0.24)).toBe(14 / 60);
    expect(quantizeMotionTime(0.76)).toBe(46 / 60);
    const head = (i: number) => simulateParticlePreviewAtTime(bound, i / 60).find((p) => p.role === "Missile");
    expect(head(4)).toBeUndefined();
    expect(head(5)?.x).toBeLessThan(head(6)!.x);
    expect(simulateParticlePreviewAtTime(bound, 0.0).length).toBeGreaterThan(0);
    expect(simulateParticlePreviewAtTime(bound, 0.5).length).toBeGreaterThan(0);
  });

  test("interactive UI presets, node inspector, WebGL bridge scrubber, and raw JSON error drawer work end-to-end", async () => {
    const sendMessageMock = jest.fn();
    window.__spellsourceUnityInstance = {
      Quit: async () => undefined,
      SendMessage: sendMessageMock,
    };

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    let currentJson = "";
    const savedJsons: string[] = [];
    const scrubEvents: { json: string; t: number }[] = [];

    const renderEditor = (val: string) => {
      act(() => {
        root.render(
          React.createElement(ParticleTimelineEditor, {
            value: val,
            exportedSpriteSheets: [
              {
                name: "pixel_flame_sheet",
                base64Png: "AAAA",
                gridCols: 2,
                gridRows: 1,
                frameCount: 2,
                fps: 12,
                pixelsPerUnit: 50,
                pivotX: 0.5,
                pivotY: 0.1,
              },
            ],
            onChange: (next) => {
              currentJson = next;
              renderEditor(next);
            },
            onSaveToCard: (next) => {
              savedJsons.push(next);
            },
            onScrubInWebGL: (next, t) => {
              scrubEvents.push({ json: next, t });
            },
          })
        );
      });
    };

    try {
      renderEditor("");

      // Select Arcane Volley preset
      const presetBtn = container.querySelector(
        '[data-testid="vfx-preset-arcane_volley"]'
      ) as HTMLButtonElement;
      act(() => {
        presetBtn.click();
      });
      expect(JSON.parse(currentJson).root.name).toBe("arcane_volley");

      // Bind exported 50 PPU sheet
      const bindBtn = container.querySelector(
        '[data-testid="bind-sprite-sheet-0"]'
      ) as HTMLButtonElement;
      act(() => {
        bindBtn.click();
      });
      expect(JSON.parse(currentJson).inlineTextures.some((t: { name: string }) => t.name === "pixel_flame_sheet")).toBe(
        true
      );

      // Click quick scrub [0.5s] -> dispatches control_particles to Unity bridge & invokes onScrubInWebGL
      const quick05 = container.querySelector(
        '[data-testid="vfx-quick-scrub-0.5"]'
      ) as HTMLButtonElement;
      act(() => {
        quick05.click();
      });
      expect(scrubEvents[scrubEvents.length - 1].t).toBe(0.5);
      expect(sendMessageMock).toHaveBeenCalledWith(
        "UnityWebComponentBridge",
        "ExecuteBridgeCommandJson",
        expect.stringContaining('"action":"control_particles"')
      );

      // Save VFX to card
      const saveBtn = container.querySelector(
        '[data-testid="vfx-save-to-card-btn"]'
      ) as HTMLButtonElement;
      await act(async () => {
        saveBtn.click();
      });
      expect(savedJsons).toHaveLength(1);
      expect(validateParticleHierarchyJson(savedJsons[0]).valid).toBe(true);

      // Open Raw JSON drawer and enter invalid JSON -> shows instant validation alert
      const toggleRaw = container.querySelector(
        '[data-testid="toggle-raw-vfx-json-btn"]'
      ) as HTMLButtonElement;
      act(() => {
        toggleRaw.click();
      });
      const rawTextarea = container.querySelector(
        '[data-testid="vfx-raw-json-textarea"]'
      ) as HTMLTextAreaElement;
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value"
        )?.set;
        setter?.call(rawTextarea, '{"schemaVersion":"0.9"}');
        rawTextarea.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const errList = container.querySelector('[data-testid="vfx-json-validation-errors"]');
      expect(errList?.textContent).toContain('schemaVersion must be "1.0"');
    } finally {
      window.__spellsourceUnityInstance = undefined;
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});

describe("RogueEncounterBuilder — ROGUE_ENCOUNTER Workspace Builder (PR 7)", () => {
  test("pure card builders emit canonical HERO, HERO_POWER, level_1..8 ENCHANTMENT, equipment_*, and ROGUE_CHOICE CardDescs", () => {
    const hero = createBossHeroCardEntry({
      name: "Molten Archon",
      hp: 55,
      armor: 10,
      heroClass: "RUST",
      heroPowerKey: "hero_power_slag_wave",
    });
    expect(hero.cardDesc).toMatchObject({
      type: "HERO",
      heroClass: "RUST",
      baseHp: 55,
      heroPower: "hero_power_slag_wave",
      attributes: { MAX_HP: 55, ARMOR: 10 },
    });

    const skill = createBossSkillCardEntry({
      name: "Slag Wave",
      manaCost: 1,
      description: "Deal 3 damage to all enemy minions.",
    });
    expect(skill.cardDesc).toMatchObject({
      type: "HERO_POWER",
      baseManaCost: 1,
    });

    const level6 = buildEncounterScalingCardEntry({
      cardKey: "level_scaling_archon",
      level: 6,
      passiveTriggerClass: "TurnStartTrigger",
    });
    expect(level6.cardDesc).toMatchObject({
      type: "ENCHANTMENT",
      attributes: { HIDDEN: true },
    });
    expect((level6.cardDesc.onInitialized as { class: string }).class).toBe("MetaSpell");
    expect(level6.cardDesc.trigger).toBeDefined();

    const equip = createEquipmentTreasureCardEntry({
      name: "Crown of Sparks",
      template: "CHEAPER_SPELLS",
    });
    expect(equip.cardKey).toMatch(/^equipment_/);
    expect(equip.cardDesc).toMatchObject({
      type: "ENCHANTMENT",
      attributes: { EQUIPMENT: true, NEVER_MULLIGANS: true },
    });

    const choice = createRogueChoiceCardEntry({
      name: "Echoing Conflagration",
      description: "Whenever you cast a spell, draw a card.",
      weight: 2.5,
      triggerEventClass: "SpellCastedTrigger",
    });
    expect(choice.cardDesc.type).toBe("ROGUE_CHOICE");
    expect(choice.cardDesc.rogueInfo).toMatchObject({
      weight: 2.5,
    });

    let deck: string[] = [];
    deck = adjustDeckCardCopies(deck, "spell_fireball", 2);
    deck = adjustDeckCardCopies(deck, "minion_ember_guard", 1);
    deck = adjustDeckCardCopies(deck, "spell_fireball", -1);
    expect(deck).toEqual(["spell_fireball", "minion_ember_guard"]);
  });

  test("interactive RogueEncounterBuilder creates boss hero/skill, edits decklist & rewards, saves encounter, and launches seeded match", async () => {
    const initialCards: CardsMap = {
      minion_ember_guard: {
        cardKey: "minion_ember_guard",
        cardDesc: {
          name: "Ember Guard",
          type: "MINION",
          heroClass: "RUST",
          baseManaCost: 2,
          baseAttack: 2,
          baseHp: 3,
        },
      },
    };

    const commits: {
      cardsMap: CardsMap;
      encounterSpec: RogueEncounterSpec;
      summary: string;
    }[] = [];
    const launchedSeeds: number[] = [];

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    try {
      act(() => {
        root.render(
          React.createElement(RogueEncounterBuilder, {
            projectId: "proj-rogue-1",
            headRevisionId: "rev-0001",
            cardsMap: initialCards,
            encounterSpec: {
              encounterLevel: 3,
              bossDeckCardIds: ["minion_ember_guard"],
              seed: 777123,
            },
            onCommitEncounter: async (payload) => {
              commits.push(payload);
            },
            onLaunchSeededEncounter: (seed) => {
              launchedSeeds.push(seed);
            },
          })
        );
      });

      // 1. Create New Boss Hero inline
      act(() => {
        (container.querySelector('[data-testid="toggle-new-boss-hero-btn"]') as HTMLButtonElement).click();
      });
      act(() => {
        (container.querySelector('[data-testid="confirm-create-boss-hero-btn"]') as HTMLButtonElement).click();
      });

      // 2. Create New Boss Skill inline
      act(() => {
        (container.querySelector('[data-testid="toggle-new-boss-skill-btn"]') as HTMLButtonElement).click();
      });
      act(() => {
        (container.querySelector('[data-testid="confirm-create-boss-skill-btn"]') as HTMLButtonElement).click();
      });

      // 3. Increment minion_ember_guard in Boss Decklist (1 -> 2 copies)
      act(() => {
        (container.querySelector('[data-testid="deck-inc-minion_ember_guard"]') as HTMLButtonElement).click();
      });
      expect(
        container.querySelector('[data-testid="boss-deck-total-counter"]')?.textContent
      ).toContain("2");

      // 4. Create Passive equipment_* Treasure & ROGUE_CHOICE reward card
      act(() => {
        (container.querySelector('[data-testid="create-treasure-btn"]') as HTMLButtonElement).click();
        (container.querySelector('[data-testid="create-rogue-choice-btn"]') as HTMLButtonElement).click();
      });

      // 5. Click "Launch Seeded Boss Encounter in WebGL" (commits + launches seed 777123)
      const launchBtn = container.querySelector(
        '[data-testid="launch-seeded-encounter-btn"]'
      ) as HTMLButtonElement;
      await act(async () => {
        launchBtn.click();
      });

      expect(commits).toHaveLength(1);
      expect(launchedSeeds).toEqual([777123]);

      const committed = commits[0];
      expect(committed.encounterSpec.bossHeroCardKey).toBe("hero_boss_cinder_lord_ignis");
      expect(committed.encounterSpec.bossHeroPowerCardKey).toBe("hero_power_pyroclasmic_decree");
      expect(committed.encounterSpec.bossDeckCardIds).toEqual([
        "minion_ember_guard",
        "minion_ember_guard",
      ]);
      expect(committed.encounterSpec.rewardTreasureCardKeys).toEqual(
        expect.arrayContaining([
          "equipment_emberforged_signet",
          "rogue_choice_pact_of_living_flame",
        ])
      );
      expect(
        committed.cardsMap["hero_boss_cinder_lord_ignis"].cardDesc.heroPower
      ).toBe("hero_power_pyroclasmic_decree");
      expect(
        committed.cardsMap["equipment_emberforged_signet"].cardDesc.attributes
      ).toMatchObject({ EQUIPMENT: true });
      expect(
        committed.cardsMap["rogue_choice_pact_of_living_flame"].cardDesc.type
      ).toBe("ROGUE_CHOICE");
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});
