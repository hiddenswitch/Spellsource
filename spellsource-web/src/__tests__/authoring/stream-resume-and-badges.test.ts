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
  resolveBadgeReferences,
  resolveSingleBadge,
} from "../../server/authoring/stream-buffer";

describe("A1..An badge resolution, SeaweedFS S3 & quotas", () => {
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
    const next = quotas.acquireLease("artist", "ART_JOB");
    const admitted = jest.fn();
    void next.then(admitted);
    await jest.requireActual("timers/promises").setImmediate();
    jest.advanceTimersByTime(1000);
    await jest.requireActual("timers/promises").setImmediate();
    expect(admitted).not.toHaveBeenCalled();
    await lease.release();
    await (await next).release();
    expect(admitted).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

test("an entire art batch can be submitted at once and cancelled waiters use no budget", async () => {
  const quotas = new AuthoringQuotaManager({ maxConcurrentArtJobs: 2, dailyGpuImagesLimit: 8 }, {forceInMemory:true});
  const abort = new AbortController();
  const order: number[] = [];
  let running = 0, peak = 0;
  const jobs = Array.from({length:9}, async (_, i) => {
    const lease = await quotas.acquireLease("artist", "ART_JOB", 1, true, i === 4 ? abort.signal : undefined);
    order.push(i);
    peak = Math.max(peak, ++running);
    await new Promise(resolve => setTimeout(resolve, 5));
    running--;
    await lease.release();
  });
  abort.abort();
  const results = await Promise.allSettled(jobs);
  expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
  expect(order).toEqual([0,1,2,3,5,6,7,8]);
  expect(peak).toBe(2);
  await expect(quotas.acquireLease("artist", "ART_JOB")).rejects.toThrow("rolling quota");
});
