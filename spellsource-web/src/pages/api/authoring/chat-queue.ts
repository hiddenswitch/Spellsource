import type {NextApiRequest, NextApiResponse} from "next";
import {z} from "zod";
import {ChatQueue, QueueError} from "../../../server/authoring/chat-queue";
import {activeMessageId} from "../../../server/authoring/chat-runs";
import {AuthoringGraphQLDataClient} from "../../../server/authoring/graphql-data-client";
import {parseNextApiJsonBody, requireAuthoringApiAuth} from "../../../server/authoring/request-auth";

const thread = z.object({threadId: z.string().min(1).max(128)});
const remove = thread.extend({id: z.string().uuid()});
const add = remove.extend({
  messageId: z.string().min(1).max(128).nullable().optional(),
  text: z.string().trim().min(1).max(16000),
  mode: z.enum(["steer", "queue"]).default("steer"),
});

const request = z.discriminatedUnion("method", [
  thread.extend({method: z.literal("GET")}),
  add.extend({method: z.literal("POST")}),
  remove.extend({method: z.literal("DELETE")}),
]);

export default async function chatQueueHandler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  const auth = await requireAuthoringApiAuth(req, res, {allowedMethods:["GET","POST","DELETE"]});
  if (!auth) return;
  const fields = req.method === "GET" ? req.query : parseNextApiJsonBody<Record<string,unknown>>(req);
  const input = request.safeParse({...fields, method:req.method});
  if (!input.success) return res.status(400).json({error:"Choose an active response and a message of up to 16,000 characters."});
  const {threadId} = input.data;
  const client = new AuthoringGraphQLDataClient({userSub: auth.userSub, accessToken: auth.accessToken});
  const queue = new ChatQueue(threadId, auth.userSub);
  try {
    if (input.data.method === "POST") {
      const {id, messageId, mode, text} = input.data;
      let targetMessageId = messageId ?? "";
      if (targetMessageId) {
        const row = (await client.getThreadMessages(threadId)).find(row => row.id === targetMessageId);
        if (!row || row.authorSub !== auth.userSub || row.role !== "assistant") {
          return res.status(403).json({error:"You can only steer your own response."});
        }
      } else {
        if (!(await client.canReadThread(threadId))) return res.status(404).json({error:"Thread not found"});
        const currentActiveId = await activeMessageId(threadId);
        if (currentActiveId) {
          const row = (await client.getThreadMessages(threadId)).find(row => row.id === currentActiveId);
          if (row) {
            if (row.authorSub !== auth.userSub || row.role !== "assistant") {
              return res.status(403).json({error:"You can only steer your own response."});
            }
            targetMessageId = currentActiveId;
          }
        }
      }
      await queue.add(targetMessageId, {id, mode, text});
    } else {
      if (!(await client.canReadThread(threadId))) return res.status(404).json({error:"Thread not found"});
      if ("id" in input.data) await queue.remove(input.data.id);
    }
    res.status(200).json({pending: await queue.list(), activeId: await activeMessageId(threadId)});
  } catch (error) {
    if (error instanceof QueueError) return res.status(409).json({error:error.message});
    throw error;
  }
}
