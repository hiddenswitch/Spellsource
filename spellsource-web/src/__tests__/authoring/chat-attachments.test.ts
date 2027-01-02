/** @jest-environment node */
import { userUploadStore } from "../../server/authoring/user-files";
import { prepareChatAttachments } from "../../server/authoring/chat-attachments";
import { uploadedFile, uploadUrl } from "../../lib/authoring-uploads";
import { restoreAuthoringMessages } from "../../lib/authoring-chat-history";
import type { UIMessage } from "ai";

jest.mock("../../server/authoring/user-files", () => ({
  ...jest.requireActual("../../server/authoring/user-files"),
  userUploadStore: jest.fn(),
}));

const owner = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const name = "a".repeat(64) + "-spark.png";
const part = (sub: string) => ({type: "file" as const, mediaType: "image/png", filename: "Spark.png", url: uploadUrl(sub, name)});
const msg = (sub: string): UIMessage => ({id: sub, role: "user", parts: [part(sub)]});

it("persists a private URL, restores the sent image and gives the model and tools the bytes and mounted path", async () => {
  const bytes = Buffer.from("image data");
  const get = jest.fn().mockResolvedValue({bytes, mediaType: "image/png"});
  (userUploadStore as jest.Mock).mockReturnValue({get, close: jest.fn()});
  const result = await prepareChatAttachments([msg(owner)], owner, "token");
  expect(get).toHaveBeenCalledWith(name);
  expect(result.saved[0].parts).toEqual([part(owner)]);
  expect(restoreAuthoringMessages([{id: owner, role: "user", partsJson: result.saved[0].parts, status: "COMPLETE"}])[0].parts).toEqual([part(owner)]);
  expect(result.attachedImageReference).toBe("data:image/png;base64," + bytes.toString("base64"));
  expect(result.model[0].parts).toContainEqual({...part(owner), url: result.attachedImageReference});
  expect(result.model[0].parts).toContainEqual({type: "text", text: "Attached file in the coding workspace: /workspace/uploads/" + name});
});

it("rejects submitting someone else's private reference and omits its bytes from prior shared turns", async () => {
  await expect(prepareChatAttachments([msg(other)], owner, "token")).rejects.toMatchObject({status: 404});
  const result = await prepareChatAttachments([msg(other), {id: "next", role: "user", parts: [{type: "text", text: "Continue."}]}], owner, "token");
  expect(result.model[0].parts).toEqual([{type: "text", text: "[Private attachment from another participant]"}]);
});

it("rejects invented object keys and external file URLs", async () => {
  expect(uploadedFile(uploadUrl(owner, "../a.png"))).toBeNull();
  await expect(prepareChatAttachments([{...msg(owner), parts: [{...part(owner), url: "https://example.com/a.png"}]}], owner, "token")).rejects.toMatchObject({status: 400});
});

it("checks the selected artifact before persisting and restores the canonical typed reference", async () => {
  const locator = {messageId:"message", toolCallId:"generated", artifactId:"sprite"};
  const data = {...locator, title:"Pasted prompt", kind:"Upload"};
  const selected: UIMessage = {id:"selection", role:"user", parts:[{type:"data-artifactReference",data}]};
  const read = jest.fn().mockResolvedValue({artifact:{title:"Celadon Snail",kind:"Artwork"}});
  const {saved,model} = await prepareChatAttachments([selected], owner, "token", read);
  expect(read).toHaveBeenCalledWith(data);
  expect(saved[0].parts).toEqual([{type:"data-artifactReference",data:{...locator,title:"Celadon Snail",kind:"Artwork"}}]);
  expect(restoreAuthoringMessages([{id:"selection",status:"COMPLETE",role:"user",partsJson:saved[0].parts}])[0].parts).toEqual(saved[0].parts);
  expect(model[0].parts).toEqual([{type:"text",text:expect.stringContaining(JSON.stringify(locator))}]);
  await expect(prepareChatAttachments([selected], owner, "token", async()=>null)).rejects.toMatchObject({status:404});
});

it("keeps a design document as a mounted input without replacing the image reference", async () => {
  const designName = "b".repeat(64) + "-design.md";
  const file = {...part(owner), filename:"design.md", mediaType:"text/markdown", url:uploadUrl(owner, designName)};
  const get = jest.fn(async (key: string) => key === name
    ? {bytes:Buffer.from("image"), mediaType:"image/png"}
    : {bytes:Buffer.from("design notes"), mediaType:"text/markdown"});
  (userUploadStore as jest.Mock).mockReturnValue({get, close:jest.fn()});
  const result = await prepareChatAttachments([{...msg(owner), parts:[part(owner), file]}], owner, "token");
  expect(result.saved[0].parts[1]).toEqual(file);
  expect(result.model[0].parts.at(-1)).toEqual({type:"text",text:"Attached document in the coding workspace: /workspace/uploads/" + designName});
  expect(result.attachedImageReference).toBe("data:image/png;base64,aW1hZ2U=");
});

it("keeps an earlier upload usable without fetching it again when the next turn starts", async () => {
  const get = jest.fn();
  (userUploadStore as jest.Mock).mockReturnValue({get, close: jest.fn()});
  const result = await prepareChatAttachments([msg(owner),{id:"u2",role:"user",parts:[{type:"text",text:"Revise"}]}],owner,"token");
  expect(result.model[0].parts).toEqual([{type:"text",text:expect.stringContaining("/workspace/uploads/"+name)}]);
  expect(result.attachedImageReference).toBe(uploadUrl(owner,name));
  expect(get).not.toHaveBeenCalled();
});
