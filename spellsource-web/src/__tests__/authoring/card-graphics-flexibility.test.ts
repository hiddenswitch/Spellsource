import path from "node:path";
import { assignCardArt } from "../../lib/assigned-card-art";
import type { AuthoringCardEntry } from "../../lib/authoring-types";
import { handEntity } from "../../lib/card-face/hand-entity";
import { compileCardLayoutJson, compileLuauVfxScript } from "../../server/authoring/luau-vfx-compiler";

const WORKTREE_CLI = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "native",
  "spellsource-luau",
  "build",
  "linux-x86_64",
  "ss_luau_cli"
);

describe("Flexible card & battlefield minion graphics, computable Luau layout, and custom tray/badge icons", () => {
  const prevCli = process.env.SS_LUAU_CLI_PATH;

  beforeAll(() => {
    process.env.SS_LUAU_CLI_PATH = WORKTREE_CLI;
  });

  afterAll(() => {
    if (prevCli === undefined) delete process.env.SS_LUAU_CLI_PATH;
    else process.env.SS_LUAU_CLI_PATH = prevCli;
  });

  test("assignCardArt and handEntity support battlefieldCardSprite (minion base card) and statusIcon without clobbering primary portrait", () => {
    const portraitHash = "a".repeat(64);
    const pedestalHash = "b".repeat(64);
    const statusHash = "c".repeat(64);

    let entry: AuthoringCardEntry = {
      cardKey: "minion_gilded_warden",
      cardDesc: {
        name: "Gilded Warden",
        type: "MINION",
        baseManaCost: 4,
        baseAttack: 3,
        baseHp: 6,
        description: "Guard.",
        attributes: { TAUNT: true },
        art: {
          cardLayoutJson: JSON.stringify({ preset: "middle_tray" }),
        },
      },
    };

    entry = assignCardArt(entry, portraitHash, "sprite");
    entry = assignCardArt(entry, pedestalHash, "battlefieldCardSprite");
    entry = assignCardArt(entry, statusHash, "statusIcon");

    expect(entry.artHash).toBe(portraitHash);
    expect(entry.cardDesc.art?.sprite?.named).toBe(`/art/${portraitHash}.png`);
    expect(entry.cardDesc.art?.battlefieldCardSprite?.named).toBe(`/art/${pedestalHash}.png`);
    expect(entry.cardDesc.art?.statusIcon).toBe(`/art/${statusHash}.png`);

    const layoutObj = JSON.parse(entry.cardDesc.art?.cardLayoutJson ?? "{}");
    expect(layoutObj.preset).toBe("middle_tray");
    expect(layoutObj.baseCardSprite).toBe(`/art/${pedestalHash}.png`);

    const entity = handEntity(entry.cardDesc);
    expect(entity.art.statusIcon).toBe(`/art/${statusHash}.png`);
    expect(JSON.parse(entity.art.cardLayoutJson ?? "{}").baseCardSprite).toBe(`/art/${pedestalHash}.png`);
  });

  test("compileCardLayoutJson compiles computable Luau plan_card_layout(ctx) and rasterizes procedural 50-PPU icons & badge effects", async () => {
    const rawLayout = JSON.stringify({
      preset: "middle_tray",
      proceduralSprites: [
        {
          name: "proc_custom_effect_icon",
          width: 16,
          height: 16,
          frameCount: 2,
          seed: 2166,
          source: `
return function(frame, count)
  canvas.clear()
  canvas.rect("front", 3, 3, 10, 10, 255, 200 - frame * 30, 64, 255, true)
  canvas.outline_layer("front", "contour", 29, 30, 95, 255, 4)
end`,
        },
      ],
      luauScript: {
        seed: 2166,
        source: `
return function(ctx)
  local dock = ctx.is_battlefield and "above_stats" or "middle_band"
  return {
    elements = {
      iconTray = { dock = dock, offsetPx = { 0, ctx.snap_px(2) } },
      attackIcon = { sprite = ctx.is_buffed_attack and "proc_custom_effect_icon" or "stat_sword_w1" },
      baseCard = { color = ctx.is_opposing and "#FF8899FF" or "#FFFFFFFF" }
    },
    trayIcons = {
      { id = "custom_aura", sprite = "proc_custom_effect_icon", order = 1, fps = 12 }
    },
    badgeEffects = {
      attack = { when = "buffed", clip = "proc_custom_effect_icon", fps = 12 }
    }
  }
end`,
      },
    });

    const { compiledJson, validation } = await compileCardLayoutJson(rawLayout);
    expect(validation?.hooks).toContain("plan_card_layout");
    expect(validation?.programs.map((p) => p.name)).toEqual([
      "CardLayout",
      "proc_custom_effect_icon",
    ]);

    const compiled = JSON.parse(compiledJson);
    expect(typeof compiled.luauScript?.bytecodeB64).toBe("string");
    expect(compiled.luauScript.bytecodeB64.length).toBeGreaterThan(32);
    expect(compiled.inlineTextures).toHaveLength(1);
    expect(compiled.inlineTextures[0]).toMatchObject({
      name: "proc_custom_effect_icon",
      gridCols: 2,
      gridRows: 1,
      pixelsPerUnit: 50,
    });
    expect(compiled.inlineTextures[0].base64Png.length).toBeGreaterThan(40);
  });

  test("compileLuauVfxScript supports new card/badge sockets (base_card, attack_badge, health_badge, icon_tray, mana_badge) in API 3 and ABI v2", async () => {
    const api3Res = await compileLuauVfxScript({
      apiVersion: 3,
      seed: 2166,
      proceduralSprites: [
        {
          name: "badge_spark",
          width: 8,
          height: 8,
          frameCount: 2,
          seed: 2166,
          source: `return function(f) canvas.rect("front", 2, 2, 4, 4, 255, 220, 90, 255, true) end`,
        },
      ],
      source: `
return {
  plan_launch = function(ctx, p)
    for _, t in ipairs(ctx.targets) do
      local f = p:flight("badge_spark", ctx.source.mana_badge, ctx.source.attack_badge, t.health_badge, t.attack_badge, 0, 6)
      p:contact(t, f)
      p:clip("badge_spark", t.icon_tray, f.arrival)
      p:clip("badge_spark", t.base_card, f.arrival + 1)
    end
  end
}`,
    });
    expect(api3Res.validation.hooks).toContain("plan_launch");
    expect(api3Res.compiled.bytecodeB64).toBeTruthy();

    const v2Res = await compileLuauVfxScript({
      apiVersion: 2,
      seed: 2166,
      source: `
return {
  impact = function(evt, fx)
    fx.punch_scale("target_attack", 0.35, 0.35, 0.25)
    fx.flash_color("target_health", "#88FF98", 0.30)
    fx.flash_color("target_base_card", "#FFD84D", 0.25)
    fx.shake_px("target_icon_tray", 2, 1, 0.20)
  end
}`,
    });
    expect(v2Res.compiled.bytecodeB64).toBeTruthy();
  });
});
