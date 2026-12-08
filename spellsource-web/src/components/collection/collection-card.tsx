import React, { FunctionComponent } from "react";
import CardDisplay, { CardDef } from "./card-display";
import * as styles from "./collection-card.module.scss";
import { DeepPartial } from "../../lib/deep-partial";
import Link from "next/link";

interface CollectionCardProps {
  card: DeepPartial<CardDef>;
}

const CollectionCard: FunctionComponent<CollectionCardProps> = (props) => {
  const { card } = props;
  return (
    <span className={styles.span}>
      <CardDisplay {...card} />
      <Link href={"/card-editor?card=" + card.id}>Open in Card Editor</Link>
    </span>
  );
};

export default CollectionCard;
