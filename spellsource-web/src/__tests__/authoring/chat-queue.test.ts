/** @jest-environment node */
import {Agent, type MastraLanguageModel} from "@mastra/core/agent";
import {createTool} from "@mastra/core/tools";
import {MockLanguageModelV3, convertArrayToReadableStream} from "ai/test";
import {convertToModelMessages} from "ai";
import {z} from "zod";
import {ChatQueue, QueueError, steeringStep} from "../../server/authoring/chat-queue";
import {ChatRun} from "../../server/authoring/chat-runs";
import {expandFollowUps, type FollowUp} from "../../lib/authoring-follow-up";
import {restoreAuthoringMessages} from "../../lib/authoring-chat-history";

const item = (id:string, mode: FollowUp["mode"] = "steer"): FollowUp => ({id, text:"input " + id, mode});
let serial = 0;
let run: ChatRun;
let queue: ChatQueue;
const messageId = "response";
beforeEach(async () => {
  const threadId = "q" + serial++;
  queue = new ChatQueue(threadId, "designer");
  run = await ChatRun.claim({threadId, projectId:"project", messageId, gqlClient:null});
});
afterEach(async () => {await run.finish();});

it("orders by delivery boundary, deduplicates retries, and seals when drained", async () => {
  for (const entry of [item("1","queue"), item("2"), item("3"), item("4","queue")]) await queue.add(messageId, entry);
  const reloaded = new ChatQueue(run.options.threadId, "designer");
  expect((await new ChatQueue(run.options.threadId, "other").list()).map(entry => entry.id)).toEqual(["1","2","3","4"]);
  expect(await new ChatQueue(run.options.threadId + "-isolated", "other").list()).toEqual([]);
  expect((await reloaded.takeSteers(messageId)).map(entry => entry.id)).toEqual(["2","3"]);
  await queue.add(messageId, item("2"));
  expect((await queue.nextTurn(messageId))?.id).toBe("1");
  expect((await queue.nextTurn(messageId))?.id).toBe("4");
  expect(await queue.nextTurn(messageId)).toBeUndefined();
  await expect(queue.add(messageId,item("5"))).rejects.toThrow(QueueError);
});

it("never sends removed or stopped messages in a later response", async () => {
  await Promise.all([queue.add(messageId, item("1")),queue.add(messageId, item("2"))]);
  await queue.remove("1");
  run.stop();
  await run.finish();
  await expect(queue.add(messageId,item("3"))).rejects.toThrow(QueueError);
  run = await ChatRun.claim({...run.options,messageId:"other"});
  expect(await queue.takeSteers("other")).toEqual([]);
  expect(await queue.nextTurn("other")).toBeUndefined();
  expect((await queue.list()).map(entry => entry.id)).toEqual(["2"]);
});

it("accepts a racing add into the next turn or rejects it without losing the draft", async () => {
  const [added, taken] = await Promise.allSettled([queue.add(messageId,item("x")), queue.nextTurn(messageId)]);
  expect(taken).toMatchObject({status:"fulfilled",value:added.status === "fulfilled" ? {id:"x"} : undefined});
  expect(await queue.list()).toEqual([]);
});

it("delivers steering to the real Mastra model loop immediately after tools, leaving queued input for a fresh turn", async () => {
  const prompts: unknown[] = [];
  const model = new MockLanguageModelV3({
    doStream: async ({prompt}) => {
      prompts.push(prompt);
      const first = prompts.length === 1;
      return {stream:convertArrayToReadableStream([
        ...(first ? [{type:"tool-call" as const, toolCallId:"t1",toolName:"lookup",input:"{}"}] : [
          {type:"text-start" as const,id:"answer"},
          {type:"text-delta" as const,id:"answer",delta:"done"},
          {type:"text-end" as const,id:"answer"},
        ]),
        {type:"finish" as const, finishReason:{unified:first ? "tool-calls" as const : "stop" as const,raw:undefined},
          usage:{inputTokens:{total:1,noCache:1,cacheRead:0,cacheWrite:0},outputTokens:{total:1,text:1,reasoning:0}}},
      ])};
    },
  });
  const lookup = createTool({id:"lookup",description:"Lookup", inputSchema:z.object({}), execute:async () => {
    await queue.add(messageId, item("later","queue"));
    await queue.add(messageId, item("now"));
    return "result";
  }});
  const agent = new Agent({id:"test", name:"test", instructions:"Test", model:model as unknown as MastraLanguageModel, tools:{lookup}});
  const output = await agent.stream("initial", {maxSteps:3,
    prepareStep:steeringStep(queue,messageId,run.signal,data => run.append({type:"data-followUp",data}))});
  expect(await output.text).toBe("done");
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toEqual(expect.arrayContaining([expect.objectContaining({role:"user",content:[expect.objectContaining({type:"text",text:"input now"})]})]));
  expect(JSON.stringify(prompts)).not.toContain("input later");
  expect((await queue.nextTurn(messageId))?.id).toBe("later");
  expect(run.savedParts()).toMatchObject([{type:"data-followUp",data:{text:"input now"}}]);
});

it("restores steering as user input between assistant outputs after reload", async () => {
  for (const id of ["one","two"]) {
    run.append({type:"text-start",id});
    run.append({type:"text-delta",id,delta:id});
    run.append({type:"text-end",id});
    if (id === "one") run.append({type:"data-followUp",data:{...item("now"),authorSub:"other",authorDisplayName:"Bob"}});
  }
  const saved = restoreAuthoringMessages([{role:"assistant",id:messageId,status:"COMPLETE",partsJson:run.savedParts()}]);
  expect(expandFollowUps(saved, "designer")[1].parts).toEqual([{type:"text",text:"[Steer from Bob]: input now"}]);
  expect(await convertToModelMessages(expandFollowUps(saved))).toMatchObject([
    {role:"assistant",content:[{text:"one"}]}, {role:"user",content:[{text:"input now"}]}, {role:"assistant",content:[{text:"two"}]},
  ]);
});

it("accepts unbound pre-start steers before a response ID exists and delivers them on step 0", async () => {
  await queue.add("", item("early-steer"));
  await queue.add("", item("early-queue", "queue"));
  const delivered: FollowUp[] = [];
  const added: unknown[] = [];
  const step = steeringStep(queue, messageId, run.signal, entry => delivered.push(entry));
  await step({
    stepNumber: 0,
    messageList: { add: (msg: unknown) => added.push(msg) },
  } as unknown as import("@mastra/core/processors").ProcessInputStepArgs);
  expect(delivered.map(e => e.id)).toEqual(["early-steer"]);
  expect(added).toHaveLength(1);
  expect((await queue.nextTurn(messageId))?.id).toBe("early-queue");
});
