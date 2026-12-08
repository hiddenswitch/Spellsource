/**
 * @jest-environment node
 */
import { resolveS3Config } from "../../lib/s3-storage";
import {
  AuthoringQuotaExceededError,
  AuthoringQuotaManager,
} from "../../server/authoring/quotas";
import {
  allocateArtVariationBadges,
  AuthoringStreamReplayBuffer,
  resolveBadgeReferences,
  resolveSingleBadge,
} from "../../server/authoring/stream-buffer";

describe("Stream resume cursor recovery, A1..An badge resolution, SeaweedFS S3 & quotas", () => {
  test("recovers mid-turn streamed chunks from cursor afterSeq without loss or duplication", async () => {
    const replay = new AuthoringStreamReplayBuffer({
      threadId: "thread-resume-1",
      projectId: "proj-resume-1",
      messageId: "msg-1",
      initialSeq: 1,
    });

    replay.appendChunk({ type: "text-delta", textDelta: "Designing Beetle " });
    replay.appendChunk({ type: "text-delta", textDelta: "Knight..." });
    replay.appendChunk({
      type: "tool-input-available",
      toolName: "upsert_cards",
      input: { cardKey: "minion_beetle_knight" },
    });
    replay.appendChunk({
      type: "data-artGrid",
      badges: ["A1", "A2", "A3", "A4"],
    });

    // Simulate browser disconnect after receiving seq 2, then reconnecting with afterSeq=2
    const midStream = await AuthoringStreamReplayBuffer.resumeAfterSeq({
      threadId: "thread-resume-1",
      afterSeq: 2,
    });

    expect(midStream!.status).toBe("STREAMING");
    expect(midStream!.lastSeq).toBe(4);
    expect(midStream!.events).toHaveLength(2);
    expect(midStream!.events[0].seq).toBe(3);
    expect(midStream!.events[0].chunkJson).toMatchObject({
      type: "tool-input-available",
      toolName: "upsert_cards",
    });
    expect(midStream!.events[1].seq).toBe(4);
    expect(midStream!.events[1].chunkJson).toMatchObject({
      type: "data-artGrid",
    });

    await replay.finalize("COMPLETE");
    const completed = await AuthoringStreamReplayBuffer.resumeAfterSeq({
      threadId: "thread-resume-1",
      afterSeq: 4,
    });
    expect(completed!.status).toBe("COMPLETE");
    expect(completed!.events).toHaveLength(0);
    expect(completed!.lastSeq).toBe(4);
  });

  test("replay requires current database visibility even while a thread is cached", async () => {
    const threadId = "private-thread";
    const buffer = new AuthoringStreamReplayBuffer({ threadId, projectId: "project", messageId: "message" });
    buffer.appendChunk({ type: "text-delta", textDelta: "draft" });
    await buffer.finalize();
    const read = jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("Database unavailable"));
    const request = { threadId, afterSeq: 0, gqlClient: { getStreamEvents: read } as any };
    expect((await AuthoringStreamReplayBuffer.resumeAfterSeq(request))?.events).toHaveLength(1);
    await expect(AuthoringStreamReplayBuffer.resumeAfterSeq(request)).resolves.toBeNull();
    await expect(AuthoringStreamReplayBuffer.resumeAfterSeq(request)).rejects.toThrow("Database unavailable");
  });

  test("two observers of a card render receive its original badge", () => {
    const item = { cardKey: "sun", renderJobId: "job-one", prompt: "gold medallion",
      sha256: "a".repeat(64), artUrl: "/art/sun.png", seed: 17, modelUri: "flux", createdAt: "2026-12-08" };
    const first = allocateArtVariationBadges(undefined, [item]);
    const replay = allocateArtVariationBadges(first.nextContext, [item]);
    expect(replay).toEqual(first);
    const fresh = allocateArtVariationBadges(replay.nextContext, [{...item, renderJobId: "job-two"}]);
    expect(fresh.allocated[0].badge).toBe("B1");
  });

  test("allocates progressive A1..A4 and B1..B2 badges and resolves 'assign A2' references", () => {
    const turn1 = allocateArtVariationBadges(
      undefined,
      [1, 2, 3, 4].map((i) => ({
        sha256: `${i}`.repeat(64),
        artUrl: `/art/${`${i}`.repeat(64)}.png`,
        prompt: "armored beetle knight sprite",
        seed: 1000 + i,
        modelUri: "flux3-pixel-ep24-klein-distilled-qkv-int8-convrot.safetensors",
        createdAt: "2026-12-08T00:00:00Z",
      }))
    );

    expect(turn1.seriesPrefix).toBe("A");
    expect(turn1.allocated.map((e) => e.badge)).toEqual(["A1", "A2", "A3", "A4"]);

    const turn2 = allocateArtVariationBadges(
      turn1.nextContext,
      [5, 6].map((i) => ({
        sha256: `${i}`.repeat(64),
        artUrl: `/art/${`${i}`.repeat(64)}.png`,
        prompt: "frost beetle knight variation",
        seed: 2000 + i,
        modelUri: "flux3-pixel-ep24-klein-distilled-qkv-int8-convrot.safetensors",
        createdAt: "2026-12-08T00:01:00Z",
      }))
    );

    expect(turn2.seriesPrefix).toBe("B");
    expect(turn2.allocated.map((e) => e.badge)).toEqual(["B1", "B2"]);

    const resolvedFromPhrase = resolveSingleBadge(
      "Please assign A2 to Beetle Bash!",
      turn2.nextContext
    );
    expect(resolvedFromPhrase?.badge).toBe("A2");
    expect(resolvedFromPhrase?.sha256).toBe("2".repeat(64));
    expect(resolvedFromPhrase?.artUrl).toBe(`/art/${"2".repeat(64)}.png`);

    const multi = resolveBadgeReferences(
      "Compare a3 against b2 on the dimetric board",
      turn2.nextContext
    );
    expect(multi.map((m) => m.badge)).toEqual(["A3", "B2"]);
  });

  test("honors S3_ENDPOINT_URL with forcePathStyle=true for in-cluster SeaweedFS and enforces per-user concurrency quotas", async () => {
    const seaweed = resolveS3Config({
      endpointUrl: "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
      bucketName: "spellsource-art",
      accessKeyId: "test-id",
      secretAccessKey: "test-secret",
    });
    expect(seaweed.clientConfig.endpoint).toBe(
      "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333"
    );
    expect(seaweed.clientConfig.forcePathStyle).toBe(true);
    expect(seaweed.bucketName).toBe("spellsource-art");

    const quotas = new AuthoringQuotaManager({}, { forceInMemory: true });
    const l1 = await quotas.acquireLease("user-1", "LLM_STREAM");
    const l2 = await quotas.acquireLease("user-1", "LLM_STREAM");
    await expect(quotas.acquireLease("user-1", "LLM_STREAM")).rejects.toThrow(
      AuthoringQuotaExceededError
    );
    await l1.release();
    const l3 = await quotas.acquireLease("user-1", "LLM_STREAM");
    await l2.release();
    await l3.release();

    const b1 = await quotas.acquireLease("user-1", "BULK_RECODE", 10);
    await expect(quotas.acquireLease("user-1", "BULK_RECODE", 5)).rejects.toThrow(
      AuthoringQuotaExceededError
    );
    await b1.release();
  });
});

test("a running art job keeps its concurrency slot until release", async () => {
  jest.useFakeTimers();
  try {
    const quotas = new AuthoringQuotaManager(
      { maxConcurrentArtJobs: 1, leaseTtlSeconds: 3 }, { forceInMemory: true }
    );
    const lease = await quotas.acquireLease("artist", "ART_JOB", 1, true);
    jest.advanceTimersByTime(10_000);
    await expect(quotas.acquireLease("artist", "ART_JOB")).rejects.toThrow(AuthoringQuotaExceededError);
    await lease.release();
    await (await quotas.acquireLease("artist", "ART_JOB")).release();
  } finally {
    jest.useRealTimers();
  }
});
