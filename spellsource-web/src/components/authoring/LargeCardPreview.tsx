import BespritedArtwork from "./BespritedArtwork";
import type { AuthoringCardDesc, AuthoringCardEntry } from "../../lib/authoring-types";
import styles from "./Studio.module.css";

export default function LargeCardPreview({card, entry}: {card: AuthoringCardDesc; entry?: AuthoringCardEntry}) {
  const sprite = card.art?.sprite?.named;
  const src = entry?.artHash ? "/art/" + encodeURIComponent(entry.artHash) + ".png" : sprite?.startsWith("/") ? sprite : sprite && "/api/art/" + encodeURIComponent(sprite);
  return <details className={styles.cardDetails}>
    <summary aria-label={`View details for ${card.name}`}>
      <div className={styles.face}>
        <strong>{card.name}</strong><b>{card.baseManaCost ?? 0}</b>
        {src && <img alt="" src={src}/>}
        <p>{card.description}</p>
        {card.type === "MINION" && <footer>{card.baseAttack} / {card.baseHp}</footer>}
      </div>
    </summary>
    {src && <BespritedArtwork src={src} sha256={entry?.artHash ?? undefined} card={entry?.cardKey} nativeCard={Boolean(entry?.asepriteBase64)} nativeSource={entry?.asepriteBase64 ?? undefined} />}
    {entry?.scriptModule && <details><summary>Show {entry.scriptModule.language} source</summary><pre>{entry.scriptModule.source}</pre></details>}
    <h3>Card definition</h3><pre>{JSON.stringify(card,null,2)}</pre>
  </details>;
}
