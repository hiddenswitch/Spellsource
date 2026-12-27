import { displayCard } from "../../lib/card-face/portrait";
import CardDisplay from "../collection/card-display";
import BespritedArtwork from "./BespritedArtwork";
import type { AuthoringCardDesc, AuthoringCardEntry } from "../../lib/authoring-types";
import styles from "./card-preview.module.scss";

export default function LargeCardPreview({card, entry}: {card: AuthoringCardDesc; entry?: AuthoringCardEntry}) {
  const sprite = card.art?.sprite?.named;
  const src = entry?.artHash ? `/art/${encodeURIComponent(entry.artHash)}.png` :
    sprite && (/^(?:https?:\/\/|data:|\/)/.test(sprite) ? sprite : "/api/art/" + encodeURIComponent(sprite));
  const display = displayCard(card, entry?.artHash);
  return <details className={styles.cardDetails}>
    <summary aria-label={`View details for ${card.name}`}>
      <CardDisplay draft {...(display as Record<string, unknown>)} />
    </summary>
    {src && <BespritedArtwork src={src} sha256={entry?.artHash ?? undefined} card={entry?.cardKey} nativeCard={Boolean(entry?.asepriteBase64)} nativeSource={entry?.asepriteBase64 ?? undefined} />}
    {Array.isArray(card.tooltips) && card.tooltips.length > 0 && (
      <div>
        <h3>Tooltips</h3>
        <ul>
          {card.tooltips.map((t, i) => (
            <li key={i}>
              {Array.isArray(t.keywords) && t.keywords.length > 0 ? `[${t.keywords.join(", ")}] ` : ""}
              {t.text.replace(/<[^>]+>/g, "")}
            </li>
          ))}
        </ul>
      </div>
    )}
    {entry?.scriptModule && <details><summary>Show {entry.scriptModule.language} source</summary><pre>{entry.scriptModule.source}</pre></details>}
    <h3>Card definition</h3><pre>{JSON.stringify(card,null,2)}</pre>
  </details>;
}
