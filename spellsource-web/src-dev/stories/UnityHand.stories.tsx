import React from "react";
import type {Meta, StoryObj} from "@storybook/nextjs-vite";
import {nativeStoryMeta} from "./native-controls";
import type {SpellsourceWebGLCanvasHandle} from "../../src/components/webgl/SpellsourceWebGLCanvas";
import {NativeViewport, uiTargets} from "./NativeViewport";
import definitions from "./card-fixtures.json";
import {handGrid, maxGridSize, measureGridCenter} from "./hand-grid";
import hand from "./fixtures/04_empty_10cards_open_or_hover.json";
const meta = {title: "Unity/Hand", ...nativeStoryMeta} satisfies Meta;
export default meta;
export const TenCardsWithSpellsAndMinions: StoryObj<typeof meta> = {render: () => <NativeViewport message={hand} />};

function handWithGrid(size: number) {
  const index = definitions.find(c => c.cardKey === "spell_index_spark")!;
  const hierarchy = index.cardDesc.art!.particleHierarchyJson!;
  const marker = JSON.parse(hierarchy);
  const texture = marker.inlineTextures[0];
  texture.name = "hand_grid_" + size;
  texture.base64Png = handGrid(size).toDataURL("image/png").split(",")[1];
  const ps = marker.root.particleSystem;
  ps.textureSheetAnimation.sprites[0].spriteName = texture.name + "_0";
  ps.textureSheetAnimation.sprites[0].assetPath = "inline://" + texture.name;
  ps.main.startSpeed = {mode:"Constant", constant:0};
  ps.main.maxParticles = 1;
  ps.main.startLifetime = {mode:"Constant", constant:1};
  ps.main.duration = 1;
  ps.emission.rateOverTime = {mode:"Constant", constant:1};
  ps.emission.bursts = [{time:0, minCount:1, maxCount:1, cycleCount:1, probability:1}];
  for (const module of [ps.shape, ps.colorOverLifetime, ps.sizeOverLifetime, ps.velocityOverLifetime, ps.noise]) {
    module.enabled = false;
  }
  const gridTexture = new URL("/story-fixtures/hand-grid/" + size, location.origin).href;
  const assignedSpark = new URL("/story-fixtures/index-spark-illustration.png", location.origin).href;
  const faces = [
    {name:"Grid Illustration", sprite:gridTexture},
    {name:"Grid Particle", particleHierarchyJson:JSON.stringify(marker)},
    {name:"Index Spark", sprite:assignedSpark, particleHierarchyJson:hierarchy},
    {name:"Index Spark", particleHierarchyJson:hierarchy},
  ];
  const entities = hand.gameState.entities.filter(entity => entity.owner !== 0 ||
    entity.location.zone !== "HAND" || entity.location.index < faces.length).map(entity => {
      if (entity.owner !== 0 || entity.location.zone !== "HAND") return entity;
      const i = entity.location.index;
      const face = faces[i];
      return {...entity, name:face.name, cardId:"spell_story_grid_" + i + "_" + size,
        ...(i >= 2 ? {manaCost:index.cardDesc.baseManaCost, baseManaCost:index.cardDesc.baseManaCost} : {}),
        cardType:"SPELL", attack:undefined, baseAttack:undefined, hp:undefined, baseHp:undefined, maxHp:undefined,
        description:i < 2 ? "Two source pixels mark the center." : index.cardDesc.description,
        art:{...entity.art, sprite:face.sprite ? {named:face.sprite} : undefined, particleHierarchyJson:face.particleHierarchyJson}};
    });
  return {...hand, gameState:{...hand.gameState, entities}, actions:{...hand.actions, all:hand.actions.all.filter(a=>a.actionType==="END_TURN")}};
}

function PixelGridPreview({size}: {size:number}) {
  const study = React.useMemo(()=>handWithGrid(size), [size]);
  const [player, setPlayer] = React.useState<SpellsourceWebGLCanvasHandle>();
  const [measurement, setMeasurement] = React.useState<{size:number; caption:string}>();
  React.useEffect(()=>{
    const canvas = player?.getCanvas();
    if (!canvas || !player) return;
    const sample = document.createElement("canvas");
    const context = sample.getContext("2d",{willReadFrequently:true})!;
    let timer = 0, animation = 0;
    const readings = new Map<string,string>();
    const previous = new Map<string,string>();
    const measure = () => {
      if (!canvas.isConnected) return;
      const hand = player.inspectUnityGameState()?.localPlayer.hand;
      const illustration = hand?.find(card=>card.cardId==="spell_story_grid_0_"+size);
      const particle = hand?.find(card=>card.cardId==="spell_story_grid_1_"+size);
      if (!illustration || !particle) {
        timer=window.setTimeout(schedule,150);
        return;
      }
      const [width,height] = [canvas.width, canvas.height];
      const targets = uiTargets(player).filter(t=>t.parentName.endsWith("/Hand"));
      for (const [label,card] of [["Illustration",illustration],["Particle",particle]] as const) {
        // The release player inserts visible hyphens when it wraps a card title.
        // Identify the fixture by entity ID so the readout survives that layout.
        const target = targets.find(t=>Number(/\bid=(-?\d+)\b/.exec(t.name)?.[1])===card.id);
        const center = target && measureGridCenter(canvas, context, target.xMin, target.xMax);
        if (!center) {
          previous.delete(label);
          continue;
        }
        // Unity can stretch the previous frame while resizing its framebuffer.
        // Confirm each marker on a later frame before caching its dimensions.
        const reading = label+" "+center.w+" × "+center.h+" px";
        if (previous.get(label) === reading) readings.set(label,reading);
        else readings.delete(label);
        previous.set(label,reading);
      }
      setMeasurement({size,caption:width+" × "+height+" framebuffer px · "+
        (readings.size ? [...readings.values()].sort().join(" · ") : "Reveal a grid card to measure its center.")});
      if (readings.size<2) timer=window.setTimeout(schedule,250);
    };
    const schedule = () => {
      clearTimeout(timer);
      cancelAnimationFrame(animation);
      animation=requestAnimationFrame(measure);
    };
    const observer = new MutationObserver(()=>{readings.clear();previous.clear();schedule();});
    observer.observe(canvas,{attributes:true,attributeFilter:["width","height"]});
    schedule();
    return ()=>{clearTimeout(timer);cancelAnimationFrame(animation);observer.disconnect();};
  },[player,size]);
  return <div style={{position:"relative"}}>
    <NativeViewport message={study} onReady={setPlayer}/>
    <output data-source-size={size} style={{position:"absolute",top:4,left:"50%",transform:"translateX(-50%)",width:"max-content",
      maxWidth:"calc(100% - 100px)",boxSizing:"border-box",pointerEvents:"none",background:"#19172a",color:"#fff",
      padding:"3px 6px",font:"12px/1.3 system-ui, sans-serif",textAlign:"center"}}>
      {size} × {size} source px · 2 × 2 source-pixel center · {measurement?.size===size ? measurement.caption : ""}
    </output>
  </div>;
}

export const PixelGrid: StoryObj<{sourceSize:number}> = {
  args:{sourceSize:32},
  argTypes:{sourceSize:{name:"Source sprite size (px)", control:{type:"range",min:2,max:maxGridSize,step:2}}},
  render:({sourceSize})=><PixelGridPreview size={Math.max(2,Math.min(maxGridSize,Math.round(sourceSize / 2) * 2))}/>,
};
