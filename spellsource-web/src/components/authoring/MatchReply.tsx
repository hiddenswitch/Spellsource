import {useCallback,useEffect,useState} from "react";
import type {PlayableMatchSnapshot} from "../../lib/authoring-types";
import {flattenPlayableActions} from "../../lib/playable-action-buttons";
import studio from "./Studio.module.css";

export default function MatchReply({sessionId}:{sessionId:string}) {
  const [state,setState]=useState<PlayableMatchSnapshot>();
  const [error,setError]=useState("");
  const [pending,setPending]=useState(false);
  const load=useCallback(async(actionIndex?:number)=>{
    setPending(true);
    setError("");
    try {
      const res=await fetch("/api/authoring/projects",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({operation:actionIndex===undefined?"match_state":"match_action",sessionId,actionIndex})});
      const data=await res.json();
      if(!res.ok) throw new Error(data.error || "Could not open this match");
      setState(data.match);
    } catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setPending(false);}
  },[sessionId]);
  useEffect(()=>{void load()},[load]);
  const entities=state?.gameState?.entities??[];
  return <section className={studio.battle} aria-label="Playable match">
    <strong>{state?.gameOver?"Game over":state?`Turn ${state.turnNumber}`:"Connecting to match…"}</strong>
    {error && <p role="alert">{error} <button onClick={()=>void load()}>Reconnect</button></p>}
    {state && [1,0].map(owner=><div key={owner}><small>{owner ? "Opponent" : "Your board"}</small>
      {entities.filter(e=>e.owner===owner && ["BATTLEFIELD","HERO"].includes(String(e.location?.zone))).map(e=>
        <span key={e.id}>{e.art?.sprite?.named && <img alt="" src={e.art.sprite.named.startsWith("/")?e.art.sprite.named:"/api/art/"+encodeURIComponent(e.art.sprite.named)} />}
          {e.name} · {e.attack??0}/{e.hp??0}</span>)}</div>)}
    {state && <div><small>Your hand</small>{entities.filter(e=>e.owner===0 && e.location?.zone==="HAND").map(e=>
      <span key={e.id} title={e.description}>{e.manaCost ?? e.baseManaCost ?? 0} · {e.name}</span>)}</div>}
    {flattenPlayableActions(state?.actions?.all,entities,"").map(a=><button disabled={pending} key={a.actionIndex} onClick={()=>void load(a.actionIndex)}>{a.label}</button>)}
  </section>
}
