import { useEffect, useRef, useState } from "react";
import { signIn, useSession } from "next-auth/react";
import Seo from "../components/seo";
import { reportClientFailure } from "../lib/workshop-client-error";
import SpellsourceWebGLCanvas, { BattlefieldAuthoring } from "../components/webgl/SpellsourceWebGLCanvas";

type Seat = { playerKey: string; playerSecret: string; serverGameId?: string; gameId?: string };
function WorkshopOpponent({token}: {token: string}) {
  const [connection, setConnection] = useState<{seat: Seat; auth: string; trace?: string; attempt: number}>();
  const [height, setHeight] = useState(window.innerHeight);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const joining = useRef(false);
  const storageKey = "spellsource.opponent." + token;
  async function join() {
    if (joining.current) return;
    joining.current = true;
    setBusy(true);
    setError("");
    try {
      const resumeToken = sessionStorage.getItem(storageKey);
      const response = await fetch("/api/authoring/share-play", {
        method:"POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify(resumeToken ? {operation:"resume_match", opponent:true, resumeToken} : {operation:"join_opponent", token}),
      });
      if (!response.ok) {
        if (resumeToken && [403,410].includes(response.status)) sessionStorage.removeItem(storageKey);
        setError("Could not join. Check that the match is open and the invitation belongs to you.");
        return;
      }
      const result = await response.json();
      sessionStorage.setItem(storageKey, result.resumeToken);
      setConnection(previous => ({seat: result.match ?? result.session, auth:result.webglAccessToken,
        trace: response.headers.get("traceparent") ?? undefined, attempt:(previous?.attempt ?? 0) + 1}));
    } catch (cause) {
      reportClientFailure("match.request", cause, {action:"join_opponent"});
      setError("Could not connect to the match. Please try again.");
    } finally {
      joining.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    const resize = () => setHeight(window.innerHeight);
    window.addEventListener("resize",resize);
    if (sessionStorage.getItem(storageKey)) void join();
    return () => window.removeEventListener("resize",resize);
  }, [storageKey]);
  return <main style={{background:"#211d42", color:"#fff", width:"100%", minHeight:"100dvh", textAlign:"center"}}>
    {connection ? <BattlefieldAuthoring live accessToken={connection.auth} playerKey={connection.seat.playerKey}
      playerSecret={connection.seat.playerSecret} matchId={connection.seat.serverGameId ?? connection.seat.gameId}
      traceparent={connection.trace} height={height} resumeAttempt={connection.attempt} onResumeMatch={join} />
      : <div style={{padding:"20vh 16px 16px"}}>
        <img alt="Spellsource" src="/static/assets/spellsource.png" style={{width:"min(80vw, 400px)",imageRendering:"pixelated"}}/>
        <div style={{margin:"16px auto",maxWidth:420}}>Join this Workshop playtest with the opponent’s deck. No sign-in needed.</div>
        <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={join}>{busy ? "Joining…" : "Join match"}</button>
      </div>}
    {error && <div role="alert" style={{position:"fixed",bottom:12,left:12,right:12,padding:8,background:"#441d36"}}>{error}</div>}
  </main>;
}

export default function GamePage() {
  // Keep the opponent capability in the fragment, outside HTTP requests and referrers.
  const [ticket, setTicket] = useState<string | null>(null);
  useEffect(() => { setTicket(new URLSearchParams(location.hash.slice(1)).get("opponent") ?? ""); }, []);
  const { data, status } = useSession();
  const accessToken = data?.token?.error ? undefined : data?.token?.accessToken;
  const signingIn = useRef(false);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (ticket !== "" || status === "loading" || accessToken || signingIn.current) return;
    signingIn.current = true;
    void signIn("keycloak", { callbackUrl: window.location.href }).catch(() => setExpired(true));
  }, [accessToken, status, ticket]);
  useEffect(() => {
    function checkSession(event: Event) {
      if ((event as CustomEvent).detail?.phase === "authenticationRequired") setExpired(true);
    }
    window.addEventListener("spellsource-session", checkSession);
    return () => window.removeEventListener("spellsource-session", checkSession);
  }, []);
  if (ticket === null) return <main role="status">Opening game…</main>;
  if (ticket) return <WorkshopOpponent token={ticket} />;
  if (expired)
    return (
      <main>
        <p>Your game session ended.</p>
        <button onClick={() => signIn("keycloak", { callbackUrl: window.location.href })}>Sign in again</button>
      </main>
    );
  if (!accessToken) return <main role="status">Signing in…</main>;
  return (
    <>
      <Seo viewport="width=device-width, height=device-height, initial-scale=1, user-scalable=no, viewport-fit=cover" />
      <style jsx global>{`
        html,
        body,
        #__next {
          width: 100%;
          height: 100%;
          margin: 0;
          overflow: hidden;
          background: #000;
        }
      `}</style>
      <SpellsourceWebGLCanvas key={data?.token?.sub} browserAccessToken={accessToken} layout="fullscreen" showDefaultLoadingOverlay showSessionRecoveryOverlay />
    </>
  );
}
