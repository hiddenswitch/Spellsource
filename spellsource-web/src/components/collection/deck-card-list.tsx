import React, { type ButtonHTMLAttributes, type Ref } from "react";
import styles from "./deck-card-list.module.scss";

export interface DeckListEntry {
  cardId: string;
  name: string;
  count: number;
  manaCost?: number;
}

export function sortDeckEntries(a: DeckListEntry, b: DeckListEntry) {
  return (a.manaCost ?? Infinity) - (b.manaCost ?? Infinity) || a.name.localeCompare(b.name);
}

export function DeckCardList({children}: React.PropsWithChildren) {
  return <ul className={styles.list}>{children}</ul>;
}

interface DeckCardRowProps {
  entry: DeckListEntry;
  buttonProps?: ButtonHTMLAttributes<HTMLButtonElement>;
  buttonRef?: Ref<HTMLButtonElement>;
  invalidCount?: boolean;
  invalidClass?: boolean;
  nameStyle?: React.CSSProperties;
}

export function DeckCardRow({entry, buttonProps, buttonRef, invalidCount, invalidClass, nameStyle}: DeckCardRowProps) {
  const content = <>
    <span className={styles.cost} aria-label={entry.manaCost == null ? "Unknown mana cost" : `${entry.manaCost} mana`}>{entry.manaCost ?? "–"}</span>
    <span className={styles.name} style={nameStyle} data-invalid={invalidClass || undefined}>{entry.name}</span>
    <span className={styles.count} data-invalid={invalidCount || undefined} aria-label={`${entry.count} copies`}>×{entry.count}</span>
  </>;
  return <li>
    {buttonProps ? <button {...buttonProps} ref={buttonRef} className={styles.row} type="button">{content}</button>
      : <div className={styles.row}>{content}</div>}
  </li>;
}
