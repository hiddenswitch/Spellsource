import {createHash} from "node:crypto";
import sharp from "sharp";
import {z} from "zod";
import {readWorkspaceArtBytes} from "./art-proposals";
import {compileBoardLayout} from "./luau-vfx-compiler";

type Owner = Parameters<typeof readWorkspaceArtBytes>[0];
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const artifact = (suffix: string) => z.string().max(200).regex(/^\/workspace\/artifacts\/[A-Za-z0-9][A-Za-z0-9_./-]+$/)
  .refine(path => !path.includes("..") && !path.includes("//") && path.endsWith(suffix), "Use a workspace artifact ending in " + suffix);
export const layoutPath = artifact(".json");
const viewInput = z.object({
  manifestPath: layoutPath,
  luauPath: artifact(".luau").optional(),
  layoutPath: layoutPath.optional().describe("Optional revised projection for the same sketch, e.g. after moving only the markers."),
}).strict();
export const battlefieldInput = viewInput.extend({
  opposingView: viewInput.optional().describe("Optional complete second camera view for player 1. Keep friendly regions nearest that viewer."),
}).describe("Custom board returned by krea2-battlefield. Include luauPath for responsive placement. Omit for the normal game board.");

const dimension = z.number().int().min(64).max(640).multipleOf(4);
const fraction = z.number().min(0).max(1);
const region = z.object({
  name: z.string().max(32), x: fraction, y: fraction,
  width: fraction.positive(), height: fraction.positive(), scale: z.number().min(.125).max(4),
}).strict().refine(r => r.width/2 <= Math.min(r.x, 1-r.x)+1e-6 && r.height/2 <= Math.min(r.y, 1-r.y)+1e-6,
  "Move the whole guide inside the camera.");
export const regionNames = [...["friendly", "enemy"].flatMap(side =>
  ["hero", "minion_lane", "hero_power", "weapon", "graveyard", "deck", "hand", "mana"].map(key => side+"_"+key)), "end_turn"];
export const boardLayout = z.object({
  version: z.literal(1), width: dimension, height: dimension, camera: z.enum(["dimetric", "top_down"]),
  sketchSha256: hash, regions: z.array(region).length(regionNames.length),
}).strict().superRefine(({regions}, ctx) => {
  for (const name of regionNames) if (regions.filter(r => r.name === name).length !== 1)
    ctx.addIssue({code:"custom", path:["regions"], message:"Expected exactly one guide named " + name});
}).transform(layout => ({...layout, regions:regionNames.map(name => layout.regions.find(r => r.name === name)!)}));
export type BoardLayout = z.output<typeof boardLayout>;
type BattlefieldView = Pick<BoardLayout, "version" | "width" | "height" | "regions"> &
  {base64Png: string; bytecodeB64?: string};
export type MatchBattlefield = BattlefieldView & {opposingView?: BattlefieldView};

const manifest = z.object({
  layout: boardLayout, artPath: artifact(".png"), artSha256: hash,
  seed: z.number().int().nonnegative(), lora: z.string().max(200), prompt: z.string().max(5000),
}).strict();

async function bytes(owner: Owner, path: string, max: number) {
  const file = await readWorkspaceArtBytes(owner, path);
  if (!file?.bytes.length || file.bytes.length > max) throw new Error("Missing or oversized battlefield artifact " + path);
  return file.bytes;
}

async function checkPng(png: Buffer, layout: BoardLayout, scale: number) {
  const img = sharp(png, {limitInputPixels:2560*2560});
  const meta = await img.metadata();
  const w = layout.width*scale, h = layout.height*scale;
  if (meta.format !== "png" || meta.width !== w || meta.height !== h || (meta.pages ?? 1) !== 1 ||
      (meta.hasAlpha && !(await img.stats()).isOpaque))
    throw new Error(`Expected one opaque ${w}×${h} battlefield PNG. Keep the full image and the exported camera.`);
}

export async function readBoardGuide(owner: Owner, path: string) {
  const layout = boardLayout.parse(JSON.parse((await bytes(owner, layoutPath.parse(path), 16384)).toString()));
  const png = await bytes(owner, path.slice(0, path.lastIndexOf("/")+1)+"colored_sketch.png", 4*1024*1024);
  if (digest(png) !== layout.sketchSha256) throw new Error("The sketch and markers differ. Render the .blend again.");
  await checkPng(png, layout, 4);
  return {layout, ref0:"data:image/png;base64,"+png.toString("base64")};
}

export function boardPrompt(layout: BoardLayout, subject: string) {
  const {width:w, height:h} = layout;
  const iso = layout.camera === "dimetric";
  return `Use the ${iso ? "2:1 dimetric" : "top-down orthographic"} colored blockout sketch reference for spatial layout, camera geometry, and basic local colors. ${iso ? "Tactical fantasy" : "Clean indie"} pixel art, drawn ${w*4}x${h*4} px at 4x scale, of a ${w}x${h}-pixel full-bleed scene of ${subject}`;
}

export async function saveBoard(owner: Owner, layout: BoardLayout, png: Buffer, recipe: {seed:number; lora:string; prompt:string}) {
  await checkPng(png, layout, 1);
  const {userUploadStore} = await import("./user-files");
  const store = userUploadStore(owner.userSub, owner.accessToken ?? "");
  try {
    const {workspacePath:artPath} = await store.putArtifact("battlefield.png", png, "image/png");
    const data = manifest.parse({layout, artPath, artSha256:digest(png), ...recipe});
    const file = await store.putArtifact("battlefield.json", Buffer.from(JSON.stringify(data)), "application/json");
    return {artPath, manifestPath:file.workspacePath, width:layout.width, height:layout.height};
  } finally {
    store.close();
  }
}

// A Play reply pins the validated pixels and program. Replays never resolve a
// mutable workspace path or accept agent-supplied bytecode.
export async function prepareBattlefield(owner: Owner, input: z.input<typeof battlefieldInput>) {
  const {opposingView, ...main} = battlefieldInput.parse(input);
  const primary = await prepareView(owner, main);
  const alternate = opposingView && await prepareView(owner, opposingView);
  if (alternate) primary.battlefield.opposingView = alternate.battlefield;
  return {...primary, alternate};
}

async function prepareView(owner: Owner, request: z.output<typeof viewInput>) {
  const saved = manifest.parse(JSON.parse((await bytes(owner, request.manifestPath, 32768)).toString()));
  const layout = request.layoutPath ?
    boardLayout.parse(JSON.parse((await bytes(owner, request.layoutPath, 16384)).toString())) : saved.layout;
  const {version, width, height, regions} = layout;
  if (layout.sketchSha256 !== saved.layout.sketchSha256 || width !== saved.layout.width || height !== saved.layout.height)
    throw new Error("These guides belong to a different blockout. Use the matching board manifest.");
  const png = await bytes(owner, saved.artPath, 2*1024*1024);
  if (digest(png) !== saved.artSha256) throw new Error("The artwork has changed. Update the battlefield manifest.");
  await checkPng(png, layout, 1);
  const source = request.luauPath ? (await bytes(owner, request.luauPath, 16384)).toString() : "";
  if (request.luauPath && !source.trim()) throw new Error("Empty battlefield Luau file.");
  const {bytecodeB64, views, ...validation} = await compileBoardLayout(source, width, height, regions);
  const battlefield: MatchBattlefield = {version, width, height, regions, base64Png:png.toString("base64"),
    ...(bytecodeB64 ? {bytecodeB64} : {})};
  return {battlefield, validation, views};
}

// A private registration proof for the model, drawn from resolved VM output.
// Unity is the only player. No annotations enter the gameplay image or the match.
export async function boardProof(board: Awaited<ReturnType<typeof prepareView>>) {
  const png = Buffer.from(board.battlefield.base64Png,"base64");
  const height = 288;
  const tiles = await Promise.all(board.views.map(async ({aspect,row}) => {
    const width = Math.round(height*aspect);
    const rgb = await sharp(png).resize(width,height,{fit:"cover",position:"centre",kernel:"nearest"})
      .removeAlpha().toColourspace("srgb").raw().toBuffer();
    function mark(i:number, color:number) {
      const [x,y,w,h] = row.slice(5*i,5*i+4);
      if (!w) return;
      // Subpixel guides on the last row or column still need one visible pixel.
      const left = Math.min(width-1,Math.max(0,Math.round((x-w/2)*width)));
      const top = Math.min(height-1,Math.max(0,Math.round((1-y-h/2)*height)));
      const right = Math.max(left,Math.min(width-1,Math.round((x+w/2)*width)-1));
      const bottom = Math.max(top,Math.min(height-1,Math.round((1-y+h/2)*height)-1));
      for (let a=left; a<=right; ++a) for (const b of [top,bottom]) rgb.writeUIntBE(color,(b*width+a)*3,3);
      for (let b=top; b<=bottom; ++b) for (const a of [left,right]) rgb.writeUIntBE(color,(b*width+a)*3,3);
    }
    // Gold controls, mint and coral ranks. The slots replace the generic lane bounds.
    for (let i=0; i<regionNames.length; ++i) if (!regionNames[i].endsWith("_lane")) mark(i,0xffd677);
    for (let i=17; i<41; ++i) mark(i,i<29 ? 0x78ffdf : 0xff8898);
    return {input:rgb,raw:{width,height,channels:3 as const}};
  }));
  let width = 0;
  const layers = tiles.map(tile => {
    const left = width;
    width += tile.raw.width + 4;
    return {...tile,top:0,left};
  });
  width -= 4;
  const data = await sharp({create:{width,height,channels:3,background:"#0b0924"}}).composite(layers).png().toBuffer();
  return {kind:"board_diagram" as const, mimeType:"image/png" as const, width,height,
    label:"Registration proof. Desktop, tablet, portrait, landscape. Gold controls, mint friendly and coral enemy slots.",
    base64Data:data.toString("base64")};
}
