/** @jest-environment node */
import {reviewFrames,reviewPrompt} from "../../lib/cast-review";
import {editEffectTexture,textureKey} from "../../server/authoring/effect-texture";
import castBoard from "../../lib/approved-actor-cast-battlefield.json";
import sharp from "sharp";

test("capture review keeps the selected frame and samples the same visible cast in time order",()=>{
  const frames = Array.from({length:10},(_,i)=>({url:"frame-"+i,ms:i*120,
    visible:i!==0,target:i<8?12:35,completed:i<8?0:1}));
  const selected = reviewFrames(frames,3);
  expect(selected.map(f=>f.ms)).toEqual([120,360,480,840]);
  expect(reviewPrompt(selected,"frost",true,70)).toContain("360 ms (target 12)");
  expect(reviewFrames(frames,4)).toHaveLength(3);
  expect(reviewFrames(frames.slice(0,1),0)).toEqual([frames[0]]);
});

test("editing the native missile sheet changes pixels and keeps bindings and unrelated card art",async()=>{
  const source = castBoard.gameState.entities.find(e=>e.cardId==="spell_review_arcane_missile" && e.location?.zone==="HAND")!;
  const previous = source.art!.particleHierarchyJson!;
  const entry = {cardKey:source.cardId!,asepriteBase64:"original-card-layers",cardDesc:{art:{particleHierarchyJson:previous}}};
  const spec = JSON.parse(previous);
  const texture = spec.inlineTextures[0];
  const key = textureKey(entry.cardKey,texture.name,texture.base64Png);
  const pixels = await sharp(Buffer.from(texture.base64Png,"base64")).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  pixels.data.set([230,76,50,255],0);
  const png = await sharp(pixels.data,{raw:pixels.info}).png().toBuffer();
  const edited = await editEffectTexture(entry,texture.name,key,png);
  const changed = JSON.parse(edited.hierarchy);
  const decoded = await sharp(Buffer.from(changed.inlineTextures[0].base64Png,"base64")).raw().toBuffer();
  expect(decoded.equals(pixels.data)).toBe(true);
  changed.inlineTextures[0].base64Png = texture.base64Png;
  expect(changed).toEqual(spec);
  expect(edited.previous).toBe(previous);
  expect(edited.entry.asepriteBase64).toBe(entry.asepriteBase64);
  await expect(editEffectTexture(edited.entry,texture.name,key,png)).rejects.toThrow("changed");
  await expect(editEffectTexture(entry,texture.name,key,await sharp(png).resize(10,10).png().toBuffer()))
    .rejects.toThrow("dimensions");
});
