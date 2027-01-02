/**
 * @jest-environment node
 */
import { convertToModelMessages, type UIMessage } from "ai";
import {Agent} from "@mastra/core/agent";
import {referenceHistoricalImages} from "../../server/authoring/chat-attachments";
import * as files from "../../server/authoring/user-files";
import {MockLanguageModelV4,convertArrayToReadableStream} from "ai/test";
import type { GenerationContextJson } from "../../lib/authoring-types";
import { savedPartsFromChunks } from "../../lib/authoring-chat-stream";
import {
  DEFAULT_COMPACTION_MAX_ACTIVE_TOKENS,
  estimateUIMessageTokens,
  injectCompactedObservationsPrefix,
  isContextLengthOverflowError,
  prepareCachePreservingThreadWindow,
  resolveCompactionMaxActiveTokens,
  stripLeakedBinaryToolOutputs,
} from "../../server/authoring/thread-compaction";
import { formatToolResultForModel } from "../../server/authoring/tools";

describe("Codex / Mastra Observational-Memory Cache-Boundary Thread Compaction", () => {
  test("the live model sees a battlefield, the next turn gets a reusable path instead of JSON-encoded PNG", async () => {
    const png = "iVBORw0KGgo" + "B".repeat(290_000);
    const output = {media:[{kind:"board_diagram",mimeType:"image/png",base64Data:png}],
      matchingProjectCards:[{cardDesc:{art:{particleHierarchyJson:JSON.stringify({base64Png:png})}}}],
      matchSetup:{battlefield:{base64Png:png,bytecodeB64:png}}, summaryText:"Proof ready"};
    const message: UIMessage = {id:"a",role:"assistant",parts:[{type:"tool-manage_game_session",
      state:"output-available",toolCallId:"proof",input:{},output}]};
    expect(estimateUIMessageTokens(message)).toBeLessThan(2000);
    const converted = await convertToModelMessages([
      {role:"user",parts:[{type:"text",text:"Stage it"}]},message,
      {role:"user",parts:[{type:"text",text:"Clean the sofa"}]},
    ],{tools:{manage_game_session:{inputSchema: {} as never,toModelOutput:formatToolResultForModel}}});
    expect(JSON.stringify(converted)).toContain(png);
    const workspacePath = "/workspace/artifacts/preview.png";
    const putArtifact = jest.fn().mockResolvedValue({workspacePath});
    const store = jest.spyOn(files,"userUploadStore").mockReturnValue({putArtifact,close:jest.fn()} as never);
    const messages = stripLeakedBinaryToolOutputs(await referenceHistoricalImages(converted,"viewer","token"));
    expect(await referenceHistoricalImages(converted,"viewer","token")).toEqual(messages);
    expect(putArtifact).toHaveBeenCalledTimes(1);
    expect(putArtifact).toHaveBeenCalledWith("preview.png", Buffer.from(png,"base64"), "image/png");
    store.mockRestore();
    const calls: unknown[] = [];
    const model = new MockLanguageModelV4({doStream:async ({prompt})=>{
      for (const msg of prompt) if (msg.role === "tool")
        for (const part of msg.content) if (part.type === "tool-result") calls.push(part.output);
      return {stream:convertArrayToReadableStream([{type:"finish",finishReason:{unified:"stop",raw:"stop"},
        usage:{inputTokens:{total:1499,noCache:1499,cacheRead:0,cacheWrite:0},outputTokens:{total:5,text:5,reasoning:0}}}])};
    }});
    const agent = new Agent({id:"board-replay",name:"Board replay",model,instructions:"Review the saved image"});
    await (await agent.stream(messages as Parameters<Agent["stream"]>[0])).text;
    expect(calls).toEqual([{type:"text",value:expect.stringContaining("Proof ready")}]);
    expect(JSON.stringify(calls)).toContain(workspacePath);
    expect(JSON.stringify(calls)).not.toContain(png);
    expect(output.matchSetup.battlefield.base64Png).toBe(png);
  });

  test("keeps earlier 8x vision turns 100% byte-identical below threshold for KV prompt caching, then compacts once via Mastra summarizeConversation and preserves the compacted prefix across subsequent turns", async () => {
    const turn1Png8x = "iVBORw0KGgo" + "A".repeat(4000);
    const turn2Png8x = "iVBORw0KGgo" + "B".repeat(4000);
    const threadId = "11111111-2222-3333-4444-555555555555";
    let genContext: GenerationContextJson = { nextSeriesIndex: 0, badges: {} };
    const summarizeCalls: number[] = [];

    const mockSummarize = (async ({ messages }: { messages: unknown[] }) => {
      summarizeCalls.push(messages.length);
      return {
        summary: "- Created minion_brass_owl (2/3) and painted Outline pass rev 3 at 8x (1024x1024).",
        extracted: {},
        usage: { inputTokens: 420, outputTokens: 48, totalTokens: 468 },
      };
    }) as unknown as NonNullable<
      Parameters<typeof prepareCachePreservingThreadWindow>[0]["summarizeFn"]
    >;

    const msgU1: UIMessage = {
      id: "u1",
      role: "user",
      parts: [{ type: "text", text: "Open minion_brass_owl at 8x." }],
    };
    const msgA1: UIMessage = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "edit_aseprite_asset",
          toolCallId: "tc-1",
          state: "output-available",
          input: { cardKey: "minion_brass_owl", operation: "besprited_open" },
          output: {
            summaryText: "Opened minion_brass_owl.aseprite",
            media: [{ kind: "editor_capture", mimeType: "image/png", base64Data: turn1Png8x }],
          },
        } as unknown as UIMessage["parts"][number],
      ],
    };
    const msgU2: UIMessage = {
      id: "u2",
      role: "user",
      parts: [{ type: "text", text: "Audit the outline junctions." }],
    };
    const msgA2: UIMessage = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "edit_aseprite_asset",
          toolCallId: "tc-2",
          state: "output-available",
          input: { cardKey: "minion_brass_owl", operation: "besprited_audit_outlines" },
          output: {
            summaryText: "Audited Outline at 8x",
            media: [{ kind: "editor_capture", mimeType: "image/png", base64Data: turn2Png8x }],
          },
        } as unknown as UIMessage["parts"][number],
      ],
    };
    const msgU3: UIMessage = {
      id: "u3",
      role: "user",
      parts: [{ type: "text", text: "Now fill the wings." }],
    };

    // 1. Below threshold: Turn 2 and Turn 3 keep Turn 1's exact bytes (including turn1Png8x!) -> 100% KV cache hit!
    const winTurn2 = await prepareCachePreservingThreadWindow({
      messages: [msgU1, msgA1, msgU2],
      threadId,
      userSub: "designer-1",
      generationContext: genContext,
      model: "openai/gpt-4.1-mini",
      maxActiveTokens: 80_000,
      summarizeFn: mockSummarize,
      onCheckpointPersisted: async (next) => {
        genContext = next;
      },
    });
    expect(winTurn2.compactedThisTurn).toBe(false);
    expect(summarizeCalls).toHaveLength(0);

    const winTurn3Below = await prepareCachePreservingThreadWindow({
      messages: [msgU1, msgA1, msgU2, msgA2, msgU3],
      threadId,
      userSub: "designer-1",
      generationContext: genContext,
      model: "openai/gpt-4.1-mini",
      maxActiveTokens: 80_000,
      summarizeFn: mockSummarize,
      onCheckpointPersisted: async (next) => {
        genContext = next;
      },
    });
    expect(winTurn3Below.compactedThisTurn).toBe(false);
    const modelTurn2 = await convertToModelMessages(winTurn2.activeMessages);
    const modelTurn3 = await convertToModelMessages(winTurn3Below.activeMessages);
    expect(JSON.stringify(modelTurn3.slice(0, modelTurn2.length))).toBe(JSON.stringify(modelTurn2));
    expect(JSON.stringify(winTurn3Below.activeMessages)).toContain(turn1Png8x);
    expect(JSON.stringify(winTurn3Below.activeMessages)).toContain(turn2Png8x);

    // formatToolResultForModel deterministically elides non-vision inlineTextures base64Png on EVERY turn while keeping vision media PNGs intact
    const formattedVfx = formatToolResultForModel({
      summaryText: "Built ember lance VFX",
      particleHierarchySpec: {
        inlineTextures: [{ name: "spark", base64Png: turn1Png8x }],
      },
      media: [{ mimeType: "image/png", base64Data: turn2Png8x }],
    });
    expect(formattedVfx.type).toBe("content");
    expect(JSON.stringify(formattedVfx)).not.toContain(turn1Png8x);
    expect(JSON.stringify(formattedVfx)).toContain(turn2Png8x);

    // 2. Above threshold: Compacts older turns once via Mastra summarizeConversation and persists compactedUpToMessageId
    const winCompacted = await prepareCachePreservingThreadWindow({
      messages: [msgU1, msgA1, msgU2, msgA2, msgU3],
      threadId,
      userSub: "designer-1",
      generationContext: genContext,
      model: "openai/gpt-4.1-mini",
      maxActiveTokens: 2_500,
      targetRetainedTokens: 1_800,
      summarizeFn: mockSummarize,
      onCheckpointPersisted: async (next) => {
        genContext = next;
      },
    });
    expect(winCompacted.compactedThisTurn).toBe(true);
    expect(summarizeCalls).toHaveLength(1);
    expect(genContext.compaction?.compactionCount).toBe(1);
    expect(winCompacted.observations).toContain("minion_brass_owl");
    expect(winCompacted.activeMessages[0]?.role).toBe("user");

    // 3. Subsequent turn after compaction: does NOT re-compact and keeps the compacted prefix 100% byte-identical!
    const msgA3: UIMessage = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
      role: "assistant",
      parts: [{ type: "text", text: "Filled the wings on Fill layer." }],
    };
    const msgU4: UIMessage = {
      id: "u4",
      role: "user",
      parts: [{ type: "text", text: "Add top-left shading." }],
    };
    const winNextTurn = await prepareCachePreservingThreadWindow({
      messages: [msgU1, msgA1, msgU2, msgA2, msgU3, msgA3, msgU4],
      threadId,
      userSub: "designer-1",
      generationContext: genContext,
      model: "openai/gpt-4.1-mini",
      maxActiveTokens: 80_000,
      summarizeFn: mockSummarize,
      onCheckpointPersisted: async (next) => {
        genContext = next;
      },
    });
    expect(winNextTurn.compactedThisTurn).toBe(false);
    expect(summarizeCalls).toHaveLength(1);
    const compactedMsgs1 = injectCompactedObservationsPrefix(
      await convertToModelMessages(winCompacted.activeMessages),
      winCompacted.observations
    );
    const compactedMsgs2 = injectCompactedObservationsPrefix(
      await convertToModelMessages(winNextTurn.activeMessages),
      winNextTurn.observations
    );
    expect(JSON.stringify(compactedMsgs2.slice(0, compactedMsgs1.length))).toBe(
      JSON.stringify(compactedMsgs1)
    );
    expect(isContextLengthOverflowError(new Error("400 context_length_exceeded"))).toBe(true);

    // 4. Overflow recovery (`forceCompact: true`) sheds all prior messages and retains ONLY the final user turn
    const forced = await prepareCachePreservingThreadWindow({
      messages: [msgU1, msgA1, msgU2, msgA2, msgU3, msgA3, msgU4],
      threadId,
      userSub: "designer-1",
      generationContext: genContext,
      model: "openai/gpt-4.1-mini",
      forceCompact: true,
      summarizeFn: mockSummarize,
      onCheckpointPersisted: async (next) => {
        genContext = next;
      },
    });
    expect(forced.compactedThisTurn).toBe(true);
    expect(forced.activeMessages).toHaveLength(1);
    expect(forced.activeMessages[0]?.id).toBe("u4");

    // 5. stripLeakedBinaryToolOutputs removes megabyte base64 blobs from retired/unmapped tool-results
    const hugeBase64 = "A".repeat(40_000);
    const cleaned = stripLeakedBinaryToolOutputs([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "retired-1",
            toolName: "generate_card_art_variations",
            output: {
              type: "json",
              value: {
                badge: "A1",
                base64Png: hugeBase64,
                previewUrl: `data:image/png;base64,${hugeBase64}`,
              },
            },
          },
        ],
      },
    ]);
    const serializedCleaned = JSON.stringify(cleaned);
    expect(serializedCleaned).toContain("A1");
    expect(serializedCleaned).not.toContain(hugeBase64);
    expect(serializedCleaned.length).toBeLessThan(1000);

    // 6. skipAutoCompact skips compaction on user-message turn even when over threshold (Codex post-turn mode)
    const skipped = await prepareCachePreservingThreadWindow({
      messages: [msgU1, msgA1, msgU2, msgA2, msgU3],
      threadId,
      userSub: "designer-1",
      generationContext: { nextSeriesIndex: 0, badges: {} },
      model: "openai/gpt-4.1-mini",
      maxActiveTokens: 100,
      skipAutoCompact: true,
      summarizeFn: mockSummarize,
    });
    expect(skipped.compactedThisTurn).toBe(false);
    expect(skipped.activeMessages).toHaveLength(5);

    // 7. data-compaction stream chunks update in place from running -> done
    const savedCompaction = savedPartsFromChunks([
      { type: "data-compaction", id: "c-1", data: { id: "c-1", status: "running", beforeTokens: 140_000 } },
      { type: "data-compaction", id: "c-1", data: { id: "c-1", status: "done", compactedMessages: 6, beforeTokens: 140_000, afterTokens: 20_000 } },
    ]);
    expect(savedCompaction).toEqual([
      {
        type: "data-compaction",
        id: "c-1",
        data: { id: "c-1", status: "done", compactedMessages: 6, beforeTokens: 140_000, afterTokens: 20_000 },
      },
    ]);

    // 8. Codex-style whole-thread post-turn compaction (`compactAll: true`) compacts ALL active messages
    //    through the finished assistant turn, preserves recent user requests, and gives the next user
    //    turn a clean 1-message active window.
    let wholeGenCtx: GenerationContextJson = { nextSeriesIndex: 0, badges: {} };
    const whole = await prepareCachePreservingThreadWindow({
      messages: [msgU1, msgA1, msgU2, msgA2, msgU3, msgA3],
      threadId,
      userSub: "designer-1",
      generationContext: wholeGenCtx,
      model: "openai/gpt-4.1-mini",
      compactAll: true,
      summarizeFn: mockSummarize,
      onCheckpointPersisted: async (next) => {
        wholeGenCtx = next;
      },
    });
    expect(whole.compactedThisTurn).toBe(true);
    expect(whole.compactedMessageCount).toBe(6);
    expect(whole.activeMessages).toHaveLength(0);
    expect(whole.observations).toContain("[Recent User Requests]");
    expect(whole.observations).toContain("Open minion_brass_owl at 8x.");
    expect(whole.observations).toContain("Now fill the wings.");

    const nextAfterWhole = await prepareCachePreservingThreadWindow({
      messages: [msgU1, msgA1, msgU2, msgA2, msgU3, msgA3, msgU4],
      threadId,
      userSub: "designer-1",
      generationContext: wholeGenCtx,
      model: "openai/gpt-4.1-mini",
      skipAutoCompact: true,
      summarizeFn: mockSummarize,
    });
    expect(nextAfterWhole.compactedThisTurn).toBe(false);
    expect(nextAfterWhole.activeMessages).toHaveLength(1);
    expect(nextAfterWhole.activeMessages[0]?.id).toBe("u4");

    // 9. Compaction threshold defaults to 380k (near 400k context) for frontier models, and scales down for smaller self-hosted models.
    expect(DEFAULT_COMPACTION_MAX_ACTIVE_TOKENS).toBe(380_000);
    expect(resolveCompactionMaxActiveTokens(undefined)).toBe(380_000);
    expect(resolveCompactionMaxActiveTokens(400_000)).toBe(380_000);
    expect(resolveCompactionMaxActiveTokens(1_000_000)).toBe(380_000);
    expect(resolveCompactionMaxActiveTokens(131_072)).toBe(Math.floor(131_072 * 0.9));

    // 10. UI-only card renders (upsert_cards / patch_project_state) and UI-only cardsMap/resources/webglCommands
    //     are stripped from model tool output so bulk card creation never floods vision context.
    const upsertModelOut = formatToolResultForModel({
      summaryText: "Upserted 8 cards.",
      cardsMap: { huge: "x".repeat(50_000) },
      resources: [{ uri: "spellsource://x", text: "y".repeat(20_000) }],
      webglCommands: [{ type: "upsert", payload: "z".repeat(20_000) }],
      media: [
        {
          kind: "card_render",
          label: "UI Card Preview",
          mimeType: "image/png",
          base64Data: turn1Png8x,
          metadata: { cardKey: "minion_a", uiOnly: true },
        },
      ],
    });
    expect(upsertModelOut.type).toBe("text");
    expect(String((upsertModelOut as { value: string }).value)).toContain("Upserted 8 cards.");
    expect(String((upsertModelOut as { value: string }).value)).not.toContain("huge");
  });
});
