import Head from "next/head";
import { useRouter } from "next/router";
import MatchReply from "../../components/authoring/MatchReply";

export default function SharedPlaytest() {
  const { query } = useRouter();
  return <main style={{ maxWidth: 960, margin: "3rem auto", padding: "1rem" }}>
    <Head><title>Shared playtest · Spellsource</title><meta name="robots" content="noindex" /><meta name="referrer" content="no-referrer" /></Head>
    <h1>Shared playtest</h1>
    {typeof query.token === "string" &&
      <MatchReply key={query.token} setup={{ kind: "shared-snapshot", token: query.token }} label="Play from snapshot" />}
  </main>;
}
