import React, {useId, useState} from "react";
import {FiDownload} from "@react-icons/all-files/fi/FiDownload";
import {FiFileText} from "@react-icons/all-files/fi/FiFileText";
import BespritedArtwork from "./BespritedArtwork";
import styles from "./ArtworkReply.module.css";

export function ArtworkReply({src, prompt, alt, sha256, card, nativeSource, painted}: {
  src: string; prompt?: string; alt: string; sha256?: string; card?: string; nativeSource?: string;
  /** Full-resolution art rather than pixel art. */
  painted?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const promptId = useId();
  const [intrinsic, setIntrinsic] = useState<{src:string; width:number}>();
  async function download() {
    setError("");
    try {
      const response = await fetch(src);
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (!blob.size) throw new Error();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = (alt.replace(/[^a-z0-9-]+/gi, "-").slice(0, 80) || "artwork") + ".png";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch { setError("Download failed. Please try again."); }
  }
  return <figure className={styles.figure}>
    <img src={src} alt={alt} className={painted ? styles.painting : styles.image}
      style={!painted && intrinsic?.src === src ? {"--pixel-width":intrinsic.width+"px","--four-times":intrinsic.width*4+"px"} as React.CSSProperties : undefined}
      onLoad={e=>setIntrinsic({src,width:e.currentTarget.naturalWidth})}/>
    <div className={styles.actions}>
      {prompt && <button type="button" aria-label={expanded ? "Hide prompt" : "Show prompt"} aria-expanded={expanded}
        aria-controls={promptId} onClick={() => setExpanded(!expanded)}><FiFileText aria-hidden/></button>}
      {!painted && <BespritedArtwork src={src} card={card} sha256={sha256} nativeSource={nativeSource} iconOnly/>}
      <button type="button" aria-label="Download" onClick={download}><FiDownload aria-hidden/></button>
    </div>
    {expanded && <figcaption id={promptId}>{prompt}</figcaption>}
    {error && <p role="alert">{error}</p>}
  </figure>;
}
