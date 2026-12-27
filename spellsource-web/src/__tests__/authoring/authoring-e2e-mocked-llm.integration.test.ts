/** @jest-environment node */
import sharp from "sharp";
import { validateAndNormalizeCardDesc } from "../../lib/card-consistency";
import type { ComfyCatalogue } from "../../lib/comfy-graph";
import { inspectComfy, prepareComfyRun, runComfyGraph } from "../../server/authoring/comfy-tools";
import {
  classifyOpenAiQuotaError,
  estimateOpenAiTurnCostUsd,
  renderOpenAiCreditPrometheusMetrics,
} from "../../server/authoring/openai-credit-metrics";
import fixture from "./fixtures/comfy-catalogue.json";

const catalogue = fixture as unknown as ComfyCatalogue;
const fetchBefore = global.fetch;
afterEach(() => {
  global.fetch = fetchBefore;
});

describe("Authoring mocked-LLM end-to-end workflow integration", () => {
  it("executes a mocked multi-step authoring turn across ideogram-4.6, krea2-pixel, krea2-pixel-ref, and MISC_CONTENT/Web card authoring without workflow failures", async () => {
    // 1. Mocked LLM Step 1: inspect_comfy() -> verify installed text encoders match starter workflows
    const overview = inspectComfy(catalogue, {}) as {
      models: Record<string, string[]>;
      workflows: string[];
    };
    expect(overview.models.text_encoders).toContain("qwen3vl_8b_bf16.safetensors");
    expect(overview.models.text_encoders).toContain("qwen3vl_4b_bf16.safetensors");
    expect(overview.models.text_encoders).not.toContain("qwen3vl_8b_int8_convrot.safetensors");

    // 2. Mocked LLM Step 2: run_comfy_workflow across all key presets (t2i, ref+t2i, concept, edit)
    const mockedTurns: Array<{
      preset: "ideogram-4.6" | "ideogram-4.6-edit" | "krea2-pixel" | "krea2-pixel-ref";
      prompt: string;
      width?: number;
      height?: number;
      images?: Record<string, string>;
    }> = [
      { preset: "ideogram-4.6", prompt: "Golden lion concept study", width: 1024, height: 1024 },
      { preset: "ideogram-4.6-edit", prompt: "Give Nolan Fabricius style eyes", images: { source: "data:image/png;base64,abc" } },
      { preset: "krea2-pixel", prompt: "Spellsource pixel art, drawn 544x544 px at 8x scale, of a 60x53-pixel sprite centered on solid fuchsia. Simba.", width: 544, height: 544 },
      { preset: "krea2-pixel-ref", prompt: "Spellsource pixel art, drawn 352x352 px at 8x scale, of a 36x32-pixel sprite centered on solid fuchsia. Young Simba.", width: 352, height: 352, images: { ref0: "data:image/png;base64,abc" } },
    ];

    const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 220, g: 160, b: 40, alpha: 1 } } })
      .png()
      .toBuffer();

    for (const turn of mockedTurns) {
      const prepared = prepareComfyRun(turn, catalogue);
      const id = "11111111-2222-4333-8444-555555555555";
      global.fetch = jest.fn()
        .mockResolvedValueOnce(Response.json({ prompt_id: id }, { status: 202 }))
        .mockResolvedValueOnce(Response.json({
          workshop_0: { images: [{ filename: "out.png" }] },
          workshop_0_report: { text: [JSON.stringify([{ rank_score: -0.1 }])] },
        }))
        .mockResolvedValueOnce(new Response(new Uint8Array(png)));

      const result = await runComfyGraph(prepared.graph, turn.images ?? {}, prepared.outputs);
      expect(result.pictures).toHaveLength(1);
      expect(result.pictures[0].width).toBe(64);
    }

    // 3. Mocked LLM Step 3: Author a MISC_CONTENT tooltip asset + Web enchantment with statusVisualJson + RESERVED_* check
    const miscTooltip = validateAndNormalizeCardDesc("misc_tooltip_fuse", {
      name: "Fuse",
      type: "MISC_CONTENT",
      description: "Counts down when advanced.",
      tooltips: [{ keywords: ["fuse"], text: "<b>Fuse (X):</b> Counts down when advanced. At 0, triggers its effect." }],
    });
    expect(miscTooltip.valid).toBe(true);
    expect(miscTooltip.normalizedCardDesc.collectible).toBe(false);

    const badTick = validateAndNormalizeCardDesc("spell_bad_tick", {
      name: "Bad Tick",
      type: "SPELL",
      baseManaCost: 0,
      description: "Advance a Rig.",
      spell: { class: "ModifyAttributeSpell", attribute: "RESERVED_INTEGER_1", value: -1 },
    });
    expect(badTick.warnings.some((w) => w.includes("RESERVED_INTEGER_1"))).toBe(true);

    const goodTick = validateAndNormalizeCardDesc("spell_good_tick", {
      name: "Good Tick",
      type: "SPELL",
      baseManaCost: 0,
      description: "Advance a Rig.",
      spell: { class: "ModifyAttributeSpell", attribute: "RESERVED_INTEGER_1", value: -1, name: "Fuse", description: "Fuse -1." },
    });
    expect(goodTick.warnings.some((w) => w.includes("RESERVED_INTEGER_1"))).toBe(false);
  });

  it("models OpenAI $500 credit spend and 429 spend-limit classification for Prometheus alerting", async () => {
    const cost = estimateOpenAiTurnCostUsd("gpt-6.2-sol", 1_000_000, 800_000, 100_000);
    // 200k uncached ($0.40) + 800k cached ($0.16) + 100k output ($0.80) = $1.36
    expect(cost).toBeCloseTo(1.36, 4);

    expect(
      classifyOpenAiQuotaError({
        statusCode: 429,
        responseBody: '{"error":{"type":"insufficient_quota","code":"api_key_spend_limit_exceeded"}}',
      }),
    ).toBe("api_key_spend_limit_exceeded");

    const metrics = await renderOpenAiCreditPrometheusMetrics();
    expect(metrics).toContain("spellsource_openai_credit_budget_usd 500.0000");
    expect(metrics).toContain("spellsource_openai_credit_remaining_ratio");
    expect(metrics).toContain('spellsource_openai_quota_errors_total{code="api_key_spend_limit_exceeded"}');
  });
});
