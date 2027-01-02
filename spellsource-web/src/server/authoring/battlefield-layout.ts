import {createHash} from "node:crypto";
import sharp from "sharp";
import {BOARD_GUIDE_MAX_EDGE, BOARD_GUIDE_MAX_PIXELS} from "../../lib/comfy-graph";
import stock from "./stock-board.json";
import {z} from "zod";
import {readWorkspaceArtBytes} from "./art-proposals";
import {compileBoardLayout} from "./luau-vfx-compiler";

type Owner = Parameters<typeof readWorkspaceArtBytes>[0];
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const artifact = (suffix: string) => z.string().max(200).regex(/^\/workspace\/artifacts\/[A-Za-z0-9][A-Za-z0-9_./-]+$/)
  .refine(path => !path.includes("..") && !path.includes("//") && path.endsWith(suffix), "Use a workspace artifact ending in " + suffix);
export const layoutPath = artifact(".json");
const tiles = z.object({
  friendly_hero:z.boolean().optional(), friendly_hero_power:z.boolean().optional(),
  enemy_hero:z.boolean().optional(), enemy_hero_power:z.boolean().optional(),
  friendly_minion_lane:z.boolean().optional(), enemy_minion_lane:z.boolean().optional(),
}).strict();
const billboard = z.object({
  name: z.string().regex(/^[A-Za-z0-9 _.-]{1,48}$/),
  anchor:z.enum(["friendly_hero","friendly_hero_power","enemy_hero","enemy_hero_power"]),
  artPath:artifact(".png"),
  x:z.number().int().min(-256).max(256).default(0),
  y:z.number().int().min(-256).max(256).default(0),
  order:z.number().int().min(-999).max(999).refine(n=>n!==0, "Use a negative order behind or a positive order in front."),
}).strict();
const viewInput = z.object({
  placement:z.enum(["stock","custom"]).optional().describe("stock preserves Unity's native anchors, hand and scale. Only showTile patches apply. custom uses the supplied region layout (default)."),
  tiles:tiles.optional().describe("Set friendly_ or enemy_ hero, hero_power or minion_lane to false to hide that hex or the minions' backing cards. Luau showTile overrides this per region or slot."),
  billboards:z.array(billboard).max(16).optional().describe("Ordered transparent PNG layers at hero or skill anchors. Offsets are source pixels, Y up."),
  artPath: artifact(".png").optional().describe("Use any opaque native workspace PNG as the playable background. Without a manifest or layout, use stock Unity placement."),
  manifestPath: layoutPath.optional(),
  luauPath: artifact(".luau").optional(),
  layoutPath: layoutPath.optional().describe("Optional revised projection for the same sketch, e.g. after moving only the markers."),
}).strict();
export const battlefieldInput = viewInput.extend({
  opposingView: viewInput.optional().describe("Optional complete second camera view for player 1. Keep friendly regions nearest that viewer."),
}).describe("Use artPath for a finished PNG or manifestPath for a generated board. Optionally set luauPath, tiles and billboards. Omit for the normal board.");

// Unity accepts native board textures from 16 to 8192 pixels per side.
const dimension = z.number().int().min(16).max(8192);
const generatedDimension = z.number().int().min(64).max(BOARD_GUIDE_MAX_EDGE / 4).multipleOf(4);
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
  {base64Png: string; bytecodeB64?: string; placement?: "stock"|"custom"; tiles?: z.output<typeof tiles>;
   billboards?: Array<Omit<z.output<typeof billboard>, "artPath"> & {base64Png:string}>};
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

async function checkPng(png: Buffer, layout: Pick<BoardLayout,"width"|"height">, scale: number) {
  const img = sharp(png, {limitInputPixels:8192*8192});
  const meta = await img.metadata();
  const w = layout.width*scale, h = layout.height*scale;
  if (meta.format !== "png" || meta.width !== w || meta.height !== h || (meta.pages ?? 1) !== 1 ||
      (meta.hasAlpha && !(await img.stats()).isOpaque))
    throw new Error(`Expected one opaque ${w}×${h} battlefield PNG. Keep the full image and the exported camera.`);
}

export async function readBoardGuide(owner: Owner, path: string) {
  const layout = boardLayout.parse(JSON.parse((await bytes(owner, layoutPath.parse(path), 16384)).toString()));
  // The 4x generation preset has its own latent and alignment constraints.
  if (![layout.width,layout.height].every(n=>generatedDimension.safeParse(n).success) ||
      layout.width * layout.height * 16 > BOARD_GUIDE_MAX_PIXELS)
    throw new Error("Use a 16-aligned 256–3840 px sketch up to 9,216,000 pixels. Pass a finished PNG as battlefield.artPath for native playback.");
  const png = await bytes(owner, path.slice(0, path.lastIndexOf("/")+1)+"colored_sketch.png", 32*1024*1024);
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

// A workspace preview can replace only the visual layer of a saved Play.
// Treat the file like tool input. Never forward a supplied program or a match setup.
export async function prepareBoardPreview(owner: Owner, path: string) {
  const data = await bytes(owner, layoutPath.parse(path), 64 * 1024);
  const doc = JSON.parse(data.toString("utf8"));
  const {battlefield} = await prepareBattlefield(owner, doc?.battlefield);
  return battlefield;
}

// The normal Play reply pins the validated pixels and program.
export async function prepareBattlefield(owner: Owner, input: z.input<typeof battlefieldInput>) {
  const {opposingView, ...main} = battlefieldInput.parse(input);
  const primary = await prepareView(owner, main);
  const alternate = opposingView && await prepareView(owner, opposingView);
  if (alternate) primary.battlefield.opposingView = alternate.battlefield;
  return {...primary, alternate};
}

async function prepareView(owner: Owner, request: z.output<typeof viewInput>) {
  const saved = request.manifestPath ? manifest.parse(JSON.parse((await bytes(owner, request.manifestPath, 32768)).toString())) : undefined;
  const artPath = request.artPath ?? (saved && saved.artPath);
  if (!artPath) throw new Error("Supply battlefield.artPath or battlefield.manifestPath.");
  const png = await bytes(owner,artPath,32*1024*1024);
  if (saved && !request.artPath && digest(png) !== saved.artSha256)
    throw new Error("The artwork has changed. Update the battlefield manifest.");
  const layout = request.layoutPath ?
    boardLayout.parse(JSON.parse((await bytes(owner, request.layoutPath, 16384)).toString())) : saved ? saved.layout : undefined;
  if (saved && layout?.sketchSha256 !== saved.layout.sketchSha256)
    throw new Error("These guides belong to a different blockout. Use the matching board manifest.");
  const meta = await sharp(png,{limitInputPixels:8192*8192}).metadata();
  const width = dimension.parse(meta.width), height = dimension.parse(meta.height);
  const placement = request.placement ?? (layout ? undefined : "stock");
  if (placement === "custom" && !layout) throw new Error("Custom placement needs a layoutPath or a manifest.");
  if (layout && placement !== "stock" && layout.width*height !== layout.height*width)
    throw new Error("The custom layout and painting must have the same aspect ratio. Reproject the guides for the new crop.");
  await checkPng(png, {width,height}, 1);
  const version = 1;
  const regions = layout?.regions ?? stockRegions();
  let total = 0;
  const billboards: BattlefieldView["billboards"] = [];
  for (const {artPath,...layer} of request.billboards ?? []) {
    if (billboards.some(b=>b.name===layer.name || (b.anchor===layer.anchor && b.order===layer.order)))
      throw new Error("Give each billboard a unique name and each layer at an anchor a unique order.");
    const image = await bytes(owner,artPath,256*1024);
    total += image.length;
    if (total > 1024*1024) throw new Error("Billboards must fit within 1 MiB per view.");
    const meta = await sharp(image,{limitInputPixels:256*256}).metadata();
    if (meta.format!=="png" || !meta.width || !meta.height || meta.width>256 || meta.height>256 || (meta.pages??1)!==1)
      throw new Error("Use a single PNG no larger than 256 × 256 for each billboard.");
    billboards.push({...layer,base64Png:image.toString("base64")});
  }
  const source = request.luauPath ? (await bytes(owner, request.luauPath, 16384)).toString() : "";
  if (request.luauPath && !source.trim()) throw new Error("Empty battlefield Luau file.");
  const {bytecodeB64, views, ...validation} = await compileBoardLayout(source, width, height, regions);
  const battlefield: MatchBattlefield = {version, width, height, regions, base64Png:png.toString("base64"),
    ...(placement && {placement}),
    ...(request.tiles && {tiles:request.tiles}), ...(billboards.length && {billboards}),
    ...(bytecodeB64 ? {bytecodeB64} : {})};
  return {battlefield, validation, views: placement==="stock" ? stockViews() : views};
}

// Seed the visibility VM with native anchors when there is no authored layout.
// Stock mode leaves geometry to Unity at the actual viewport and unit count.
function stockRegions() {
  const {anchors,width,height} = stock.profiles[0];
  return regionNames.map(name=>{
    const [x,y] = anchors[name as keyof typeof anchors];
    if (name.endsWith("_minion_lane")) return {name,x:.5,y:y/height,width:.68,height:.15,scale:1};
    return {name,x:x/width,y:y/height,width:.02,height:.02,scale:1};
  });
}

// Use the same four Game.unity captures as the offline kit for a stock
// registration proof. The VM's custom distribution is inactive in this mode.
function stockViews() {
  return stock.profiles.map(({width,height,anchors,slots,orthoSize})=>{
    const pitch = height/(100*orthoSize);
    const rect = ([x,y,w=30*pitch,h=24*pitch]:number[]) => [x/width,y/height,w/width,h/height,1];
    const row = regionNames.flatMap(name=>rect(anchors[name as keyof typeof anchors]));
    for (const rank of [slots.friendly,slots.enemy]) {
      for (let i=0;i<12;i++) row.push(...(rank[i] ? rect([...rank[i],42*pitch,25*pitch]) : [0,0,0,0,0]));
    }
    return {row,aspect:width/height,viewHeight:height/pitch};
  });
}

// A private registration proof for the model, drawn from resolved VM output.
// Unity is the only player. No annotations enter the gameplay image or the match.
export async function boardProof(board: Awaited<ReturnType<typeof prepareView>>) {
  const png = Buffer.from(board.battlefield.base64Png,"base64");
  const height = 288;
  const {width:artW,height:artH} = board.battlefield;
  const pixels = await sharp(png).removeAlpha().toColourspace("srgb").raw().toBuffer();
  const tiles = await Promise.all(board.views.map(async ({aspect,row,viewHeight}) => {
    const width = Math.round(height*aspect);
    const pitch = height / viewHeight;
    const repeat = viewHeight > 3*artH || viewHeight*aspect > 3*artW;
    const project = (pos:number, extent:number, size:number) => {
      const texel = Math.floor((pos+.5-extent/2)/pitch + size/2);
      const period = repeat ? size : 2*size;
      const n = ((texel % period) + period) % period;
      return n < size ? n : period-1-n;
    };
    const crop = Buffer.alloc(width*height*3);
    const columns = Array.from({length:width}, (_,x)=>project(x,width,artW));
    for (let y=0; y<height; y++) {
      const line = project(y,height,artH)*artW;
      for (let x=0; x<width; x++)
        crop.writeUIntBE(pixels.readUIntBE((line+columns[x])*3,3),(y*width+x)*3,3);
    }
    const frame = sharp(crop,{raw:{width,height,channels:3}});
    const layers = [...board.battlefield.billboards ?? []].sort((a,b)=>a.order-b.order);
    if (layers.length) frame.composite(await Promise.all(layers.map(async layer=>{
      const [x,y,,,scale] = row.slice(5*regionNames.indexOf(layer.anchor));
      const texture = sharp(Buffer.from(layer.base64Png,"base64"));
      const meta = await texture.metadata();
      const ratio = scale*pitch;
      const w = Math.min(width,Math.max(1,Math.round(meta.width!*ratio)));
      const h = Math.min(height,Math.max(1,Math.round(meta.height!*ratio)));
      const input = await texture.resize(w,h,{fit:"fill",kernel:"nearest"}).png().toBuffer();
      return {input,left:Math.round(x*width+layer.x*ratio-w/2),top:Math.round((1-y)*height-layer.y*ratio-h/2)};
    })));
    const rgb = await frame.removeAlpha().toColourspace("srgb").raw().toBuffer();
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
