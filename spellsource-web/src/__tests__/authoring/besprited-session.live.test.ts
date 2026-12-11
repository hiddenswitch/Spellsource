/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

(process.env.TEST_REDIS_URL ? test : test.skip)(
  "only the registered owner and project can complete a native edit",
  async () => {
    process.env.REDIS_URI = process.env.TEST_REDIS_URL;
    const { openEditor, closeEditor, pollEditor, answerEditor, runEditorOperation } = await import("../../server/authoring/besprited-session");
    const redis = (await import("../../lib/redis-client")).default;
    const owner = randomUUID(),
      stranger = randomUUID(),
      project = randomUUID(),
      asset = "a".repeat(64);
    const session = await openEditor(owner, { project, asset });
    try {
      expect(await pollEditor(stranger, project, session)).toBeUndefined();
      expect(await pollEditor(owner, randomUUID(), session)).toBeUndefined();
      const pending = runEditorOperation(owner, project, "active", asset, { action: "capture" });
      let command;
      for (let i = 0; i < 20 && !command; i++) {
        await delay(10);
        command = await pollEditor(owner, project, session);
      }
      expect(command?.action).toBe("capture");
      await expect(runEditorOperation(owner, project, "active", asset, { action: "capture" })).rejects.toThrow("already in progress");
      expect(await answerEditor(stranger, project, session, command!.id, { png: "a" })).toBe(false);
      expect(await answerEditor(owner, project, session, randomUUID(), { png: "a" })).toBe(false);
      expect(await answerEditor(owner, project, session, command!.id, { png: "b" })).toBe(true);
      expect(await answerEditor(owner, project, session, command!.id, { png: "other" })).toBe(false);
      expect(await pending).toMatchObject({ png: "b", editor: { project, asset, session } });
      await closeEditor(owner, project, session);
      await expect(runEditorOperation(owner, project, "active", asset, { action: "capture" })).rejects.toThrow("Open the artwork");
    } finally {
      await closeEditor(owner, project, session);
      await redis.quit();
    }
  },
  10000
);
