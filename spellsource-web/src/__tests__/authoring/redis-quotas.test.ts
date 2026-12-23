/** @jest-environment node */
import Redis from "ioredis";
import { randomUUID } from "crypto";
import { AuthoringQuotaExceededError, AuthoringQuotaManager } from "../../server/authoring/quotas";

const url = process.env.TEST_REDIS_URL;
(url ? test : test.skip)("concurrent authoring workers reserve only available Redis art slots and images", async () => {
  const redis = new Redis(url!);
  const artist = randomUUID();
  const keys = ["active", "daily"].map(key => `spellsource:quota:${key}:ART_JOB:${artist}`);
  try {
    const limits = { maxConcurrentArtJobs: 2, dailyGpuImagesLimit: 5 };
    const workers = Array.from({ length: 8 }, () => new AuthoringQuotaManager(limits, { redisClient: redis }));
    const results = await Promise.allSettled(workers.map(async worker => {
      const lease = await worker.acquireLease(artist, "ART_JOB", 2);
      expect(await redis.zcard(keys[0])).toBeLessThanOrEqual(2);
      await lease.release();
      return lease;
    }));
    const leases = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    expect(leases).toHaveLength(2);
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toBeInstanceOf(AuthoringQuotaExceededError);
    }
    await Promise.all(leases.map(lease => lease.release()));
    await expect(workers[0].acquireLease(artist, "ART_JOB", 2)).rejects.toThrow("rolling quota");
    await (await workers[0].acquireLease(artist, "ART_JOB", 1)).release();
    expect(await redis.zcard(keys[1])).toBe(5);
  } finally {
    await redis.del(...keys);
    await redis.quit();
  }
});
