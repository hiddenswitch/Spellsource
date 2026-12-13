import React, {type ButtonHTMLAttributes, type CSSProperties, type Ref, useState} from "react";
import {DeckPortrait, HandCardImage} from "../../lib/card-face/hand-card-image";
import {handEntity, toRgbaString} from "../../lib/card-face/hand-entity";
import type {AuthoringCardDesc} from "../../lib/authoring-types";
import styles from "./deck-card-list.module.scss";

export interface DeckListEntry {
  cardId: string;
  name: string;
  count: number;
  manaCost?: number;
  card?: AuthoringCardDesc;
  draft?: boolean;
}

export function sortDeckEntries(a: DeckListEntry, b: DeckListEntry) {
  return (a.manaCost ?? Infinity) - (b.manaCost ?? Infinity) || a.name.localeCompare(b.name);
}

export function DeckCardList({children}: React.PropsWithChildren) {
  return <ul className={styles.list}>{children}</ul>;
}

const effects = [
  ["battlecry", "Opener", "Opener Icon Color"], ["deathrattles", "Aftermath", "Aftermath Icon Color"],
  ["taunt", "Guard", "Icon Guard"], ["rush", "Dash", "Icon Dash"], ["charge", "Blitz", "Icon Blitz"],
  ["windfury", "Double Strike", "Icon Double Strike"], ["poisonous", "Toxic", "Icon Toxic"],
  ["deflect", "Deflect", "Icon Deflect"], ["stealth", "Hidden", "Icon Hidden"], ["lifesteal", "Lifedrain", "Life Drain Icon Color"],
] as const;

function gem(file: string, label: string) {
  return <img key={label} className={styles.gem} src={"/static/assets/editor/" + encodeURIComponent(file) + ".png"} alt={label} title={label} />;
}

function stat(kind: "attack" | "health", value: number, label: string) {
  // Match Unity's compact sword and health badges, including its overflow label.
  const printed = value > 999 ? "999+" : String(Math.max(0, value));
  const sprite = kind === "attack" ? "stat_sword" : "stat_health_pill";
  const width = printed.length === 4 ? "w3_plus" : `w${printed.length}`;
  const style = {
    backgroundImage: `url(/static/assets/editor/${sprite}_${width}.png)`,
    width: 2 * ((kind === "attack" ? 12 : 9) + (printed.length - 1) * 4),
  };
  return <span className={styles.stat} style={style} data-stat={kind} role="img" aria-label={`${label} ${value}`} title={`${label} ${value}`}>
    <span aria-hidden="true">{printed}</span>
  </span>;
}

interface DeckCardRowProps {
  entry: DeckListEntry;
  buttonProps?: ButtonHTMLAttributes<HTMLButtonElement>;
  buttonRef?: Ref<HTMLButtonElement>;
  invalidCount?: boolean;
  invalidClass?: boolean;
}

export function DeckCardRow({entry, buttonProps, buttonRef, invalidCount, invalidClass}: DeckCardRowProps) {
  const [preview, setPreview] = useState<"above" | "below">();
  const row = React.useRef<HTMLLIElement>(null);
  const card = entry.card;
  const entity = card && handEntity(card);
  const show = () => setPreview((row.current?.getBoundingClientRect().top ?? 0) > 330 ? "above" : "below");
  const content = <>
    <span className={styles.cost} aria-label={entry.manaCost == null ? "Unknown mana cost" : `${entry.manaCost} mana`}><span>{entry.manaCost ?? "–"}</span></span>
    {card && <DeckPortrait card={card} draft={entry.draft} />}
    <span className={styles.name} data-invalid={invalidClass || undefined}>{entry.name}</span>
    <span className={styles.gems}>
      {entity && effects.filter(([key]) => Boolean((entity as Record<string, unknown>)[key])).map(([, label, file]) => gem(file, label))}
      {entity?.attack != null && stat("attack", entity.attack, "Attack")}
      {entity?.hp != null && stat("health", entity.hp, card?.type === "WEAPON" ? "Durability" : "Health")}
    </span>
    <span className={styles.count} data-invalid={invalidCount || undefined} aria-label={`${entry.count} copies`}>×{entry.count}</span>
  </>;
  return <li ref={row} style={{"--deck-color": entity && toRgbaString(entity.art.primary)} as CSSProperties}
    onMouseEnter={show} onMouseLeave={() => setPreview(undefined)} onFocus={show} onBlur={() => setPreview(undefined)}
    onKeyDown={event => { if (event.key === "Escape") setPreview(undefined); }}>
    {buttonProps ? <button {...buttonProps} ref={buttonRef} className={styles.row} type="button">{content}</button>
      : <div className={styles.row} tabIndex={0}>{content}</div>}
    {preview && card && <div className={styles.hoverFace} data-placement={preview} aria-hidden="true"><HandCardImage card={card} draft={entry.draft} /></div>}
  </li>;
}
