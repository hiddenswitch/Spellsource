/** @jest-environment node */
import type {UIMessage} from "ai";
import {randomUUID} from "crypto";
import {firstMessageTitle, nameNewConversation} from "../../server/authoring/chat-title";
import {AuthoringGraphQLDataClient} from "../../server/authoring/graphql-data-client";

const text = (value:string):UIMessage => ({id:randomUUID(),role:"user",parts:[{type:"text",text:value}]});

it("uses the first visible line, bounded by characters without splitting emoji", () => {
  expect(firstMessageTitle(text("  Draw   a\tblue fox\nDetails below"))).toBe("Draw a blue fox");
  expect(firstMessageTitle(text("🌗".repeat(100)))).toBe("🌗".repeat(79) + "…");
  expect(firstMessageTitle({...text("ignored"),role:"assistant"})).toBe("");
});

it("uses names for attachments and references without exposing URLs", () => {
  const file = {type:"file" as const,mediaType:"image/png",url:"data:private",filename:"Fox.png"};
  expect(firstMessageTitle({...text(""),parts:[file]})).toBe("Fox.png");
  expect(firstMessageTitle({...text(""),parts:[file,{type:"text",text:"Make a fox"}]})).toBe("Make a fox");
  expect(firstMessageTitle({...text(""),parts:[{type:"data-artifactReference",
    data:{messageId:"m",toolCallId:"t",artifactId:"a",title:"Fire Fox",kind:"Artwork"}}]})).toBe("Fire Fox");
});

it.each(["Main Thread","Card Design Thread","New chat","My custom name"])("persists a title once for %s", async title => {
  const userSub = randomUUID();
  const connect = () => new AuthoringGraphQLDataClient({userSub,accessToken:""}, {
    fetchImpl: async () => {throw new Error("ECONNREFUSED local offline test");},
  });
  const client = connect();
  const project = await client.createProject({title:"Animal cards",scope:"SINGLE_CARD"});
  const thread = await client.createChatThread({projectId:project.id, title});
  const save = async (message: UIMessage) => {
    await client.upsertChatMessage({id:message.id,projectId:project.id,threadId:thread.id,authorSub:userSub,
      role:"user",partsJson:message.parts,status:"COMPLETE",createdAt:new Date().toISOString()});
    await nameNewConversation(client,{...thread,title},message.id,message,userSub);
  };
  await save(text("Make a fox"));
  const expected = title === "My custom name" ? title : "Make a fox";
  expect((await connect().listConversationHistory())[0]).toMatchObject({id:thread.id,title:expected,projectTitle:"Animal cards"});
  await client.updateChatThread({threadId:thread.id,title:"New chat"});
  await save(text("Now draw an owl"));
  expect((await connect().getChatThread(thread.id))?.title).toBe("New chat");
});

it("honors a manual rename during the first request and leaves another owner's chat alone", async () => {
  const userSub = randomUUID();
  const client = new AuthoringGraphQLDataClient({userSub,accessToken:""}, {
    fetchImpl:async () => {throw new Error("ECONNREFUSED local offline test");},
  });
  const project = await client.createProject({title:"Cards",scope:"SINGLE_CARD"});
  const thread = await client.createChatThread({projectId:project.id,title:"New chat"});
  const original = {...thread};
  const message = text("Create a fox");
  await client.upsertChatMessage({id:message.id,projectId:project.id,threadId:thread.id,authorSub:userSub,
    role:"user",partsJson:message.parts,status:"COMPLETE",createdAt:new Date().toISOString()});
  await nameNewConversation(client,original,message.id,message,"someone else");
  expect((await client.getChatThread(thread.id))?.title).toBe("New chat");
  await client.updateChatThread({threadId:thread.id,title:"Personal collection"});
  await nameNewConversation(client,original,message.id,message,userSub);
  expect((await client.getChatThread(thread.id))?.title).toBe("Personal collection");
});
