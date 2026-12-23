import { useEffect, useRef, useState } from "react";
import { signIn, useSession } from "next-auth/react";
import Seo from "../components/seo";
import SpellsourceWebGLCanvas from "../components/webgl/SpellsourceWebGLCanvas";

export default function GamePage() {
  const { data, status } = useSession();
  const accessToken = data?.token?.error ? undefined : data?.token?.accessToken;
  const signingIn = useRef(false);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (status === "loading" || accessToken || signingIn.current) return;
    signingIn.current = true;
    void signIn("keycloak", { callbackUrl: window.location.href }).catch(() => setExpired(true));
  }, [accessToken, status]);
  useEffect(() => {
    function checkSession(event: Event) {
      if ((event as CustomEvent).detail?.phase === "authenticationRequired") setExpired(true);
    }
    window.addEventListener("spellsource-session", checkSession);
    return () => window.removeEventListener("spellsource-session", checkSession);
  }, []);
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
