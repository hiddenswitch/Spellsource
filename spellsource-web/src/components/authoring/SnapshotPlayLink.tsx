import { useAuthoringApolloClient } from "../../lib/apollo";
import { executeProjectActionGql } from "../../lib/authoring-graphql-workspace";
import {actionFailure} from "../../lib/workshop-client-error";
import {useState} from "react";
import {FiShare} from "@react-icons/all-files/fi/FiShare";
import {FiLink2} from "@react-icons/all-files/fi/FiLink2";
import ShareLink from "./ShareLink";
import styles from "./sharing.module.css";

export default function SnapshotPlayLink({ snapshotId }: { snapshotId: string }) {
  const apolloClient = useAuthoringApolloClient();
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);
  const [copied,setCopied]=useState(false);
  async function share(enabled: boolean) {
    setPending(true);
    setCopied(false);
    try {
      const data = await executeProjectActionGql<{ inviteId?: string; token?: string }>(
        apolloClient,
        "set_snapshot_play_link",
        { snapshotId, enabled }
      );
      if (data.status >= 400) throw new Error(data.error || "Unable to update play link");
      const inviteId = data.inviteId ?? data.token;
      setUrl(inviteId ? new URL("/playtest/" + inviteId, location.origin).href : "");
      setStatus(enabled ? "" : "Revoked");
    } catch (error) {
      setStatus(actionFailure(error, "Could not start this match. Please try again."));
    } finally {
      setPending(false);
    }
  }
  return <div className={styles.snapshot}>
    {url && <ShareLink label="Play-only link" url={url} copied={copied} onCopy={async ()=>{
      try { await navigator.clipboard.writeText(url); setCopied(true); }
      catch {setStatus("Select and copy the play link.");}
    }}/>}
    <div className={styles.snapshotActions}>
      {!url && <button type="button" className={styles.secondary} disabled={pending} onClick={()=>void share(true)}><FiShare aria-hidden="true"/>Share playtest</button>}
      <button type="button" className={styles.secondary} title="Revoke link" aria-label="Revoke link" disabled={pending} onClick={()=>void share(false)}><FiLink2 aria-hidden="true"/>{url && "Revoke link"}</button>
    </div>
    {status && <output>{status}</output>}
  </div>;
}
