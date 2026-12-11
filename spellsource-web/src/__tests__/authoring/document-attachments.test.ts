/** @jest-environment jsdom */
import {acceptedUploads, chatFileType, uploadChatFile, uploadMediaTypes} from "../../lib/authoring-uploads";

it.each([["notes.txt","text/plain"],["Card.MD","text/markdown"],["refs.json","application/json"],["palette.csv","text/csv"]])(
  "uploads %s as a private file part when the browser omits its MIME type", async (name, mediaType) => {
    const file = new File(["reference"], name);
    const url = "/api/authoring/uploads?name=saved";
    const previous = globalThis.fetch;
    const fetch = globalThis.fetch = jest.fn().mockResolvedValue({ok:true,json:async()=>({url,mediaType})} as Response);
    try {
      expect(chatFileType(file)).toEqual(mediaType);
      const attachment = await uploadChatFile(file);
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining(encodeURIComponent(name)),expect.objectContaining({body:file,headers:{"Content-Type":mediaType}}));
      expect(attachment.content).toEqual([{type:"file",sourceType:"url",filename:name,mimeType:mediaType,data:new URL(url,location.origin).href}]);
    } finally {globalThis.fetch = previous;}
  }
);
it("keeps image previews and rejects unsupported extensions",()=>{
  expect(chatFileType(new File(["pixels"],"shot.png",{type:"image/png"}))).toEqual("image/png");
  expect(chatFileType(new File(["text"],"index.html",{type:"text/plain"}))).toBeUndefined();
  expect(acceptedUploads).toContain(".md");
  expect(uploadMediaTypes).not.toContain("text/plain");
});
