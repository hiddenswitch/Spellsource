import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { z } from "zod";
import type { EditorCommand, editorActions, editorReference } from "../../lib/besprited-operations";
import redis from "../../lib/redis-client";

type Reference = z.infer<typeof editorReference>;
type Editor = Reference & { session: string };
type Reply = { error: string } | { png: string; revision?: number };
const home = (user: string, project: string) => "workshop:besprited:" + user + ":" + project;
const lease = (root: string, session: string) => root + ":session:" + session;
const liveSeconds = 30;
const commandSeconds = 60;

export async function openEditor(user: string, ref: Reference) {
  const root = home(user, ref.project);
  const session = randomUUID();
  await redis.multi().set(lease(root, session), JSON.stringify(ref), "EX", liveSeconds).zadd(root, Date.now(), session).expire(root, liveSeconds).exec();
  return session;
}

export async function closeEditor(user: string, project: string, session: string) {
  const root = home(user, project);
  await redis.multi().del(lease(root, session)).zrem(root, session).exec();
}

export async function pollEditor(user: string, project: string, session: string) {
  const root = home(user, project);
  const key = lease(root, session);
  if (!(await redis.expire(key, liveSeconds))) return undefined;
  await redis
    .multi()
    .zremrangebyscore(root, 0, Date.now() - 1000 * liveSeconds)
    .zadd(root, Date.now(), session)
    .expire(root, liveSeconds)
    .exec();
  const packet = await redis.get(key + ":pending");
  return packet ? (JSON.parse(packet) as EditorCommand) : null;
}

export async function answerEditor(user: string, project: string, session: string, id: string, reply: Reply) {
  const key = lease(home(user, project), session);
  return (await redis.eval("local p=redis.call('get',KEYS[1]); if not p or cjson.decode(p).id~=ARGV[1] then return 0 end; " + "redis.call('set',KEYS[2],ARGV[2],'EX',60); redis.call('del',KEYS[1]); return 1", 2, key + ":pending", key + ":result:" + id, id, JSON.stringify(reply))) === 1;
}

export async function runEditorOperation(user: string, project: string, card: string, asset: string | undefined, action: z.infer<typeof editorActions>) {
  const root = home(user, project);
  const sessions = await redis.zrangebyscore(root, Date.now() - 1000 * liveSeconds, "+inf");
  const refs = sessions.length ? await redis.mget(...sessions.map((id) => lease(root, id))) : [];
  const editors: Editor[] = refs.flatMap((raw, i) => (raw ? [{ ...(JSON.parse(raw) as Reference), session: sessions[i] }] : []));
  const matches = editors.filter((editor) => (asset ? editor.asset === asset : card === "active" || editor.card === card));
  if (!matches.length) throw new Error("Open the artwork in Besprited to edit or capture its live viewport.");
  if (matches.length !== 1) throw new Error("Several editors match. Choose an asset key or close the other view of this artwork: " + matches.map((m) => m.asset).join(", "));
  const editor = matches[0],
    key = lease(root, editor.session),
    id = randomUUID();
  const command: EditorCommand = { ...action, id };
  if (!(await redis.set(key + ":pending", JSON.stringify(command), "EX", commandSeconds, "NX"))) throw new Error("An editor operation is already in progress.");
  const result = key + ":result:" + id;
  const deadline = Date.now() + commandSeconds * 1000;
  while (Date.now() < deadline) {
    const raw = await redis.getdel(result);
    if (raw) {
      const reply = JSON.parse(raw) as Reply;
      if ("error" in reply) throw new Error(reply.error);
      return { editor, id, ...reply };
    }
    await delay(300);
  }
  throw new Error("Besprited did not acknowledge the operation. Reopen the document to inspect its saved state before retrying.");
}
