import { useQuery } from "@apollo/client/react";
import React from "react";
import PublicSiteLayout, { ContentPanel, EmptyState, PublicPageHeader } from "../components/public-site-layout";
import Link from "next/link";
import * as styles from "../components/public-site-layout.module.scss";
import { useRouter } from "next/router";
import { isArray } from "lodash";

import CardDisplay, { CardDef } from "../components/collection/card-display";
import { GetCatalogueCardsDocument } from "../__generated__/client";

const SearchResults = () => {
  const router = useRouter();
  const queryParam = router.query["query"];
  const query = isArray(queryParam) ? queryParam.join("/") : queryParam;



  const getCards = useQuery(GetCatalogueCardsDocument);

  const results = (getCards.data?.catalogueCards ?? []).filter(card => [card.id, card.cardScript.name, card.cardScript.description].join(" ").toLocaleLowerCase().includes((query ?? "").toLocaleLowerCase())).slice(0, 20);

  if (results.length === 0) {
    return (
      <PublicSiteLayout title="Search Spellsource" noindex>
        <PublicPageHeader eyebrow="Card library" title="Search results" />
        <ContentPanel variant="document">
          <EmptyState title="Nothing found">No cards match “{query}”. Try a different name or keyword.</EmptyState>
        </ContentPanel>
      </PublicSiteLayout>
    );
  } else {
    return (
      <PublicSiteLayout title="Search Spellsource" noindex>
        <PublicPageHeader eyebrow="Card library" title="Search results" />
        <ContentPanel variant="document">
          <p>Showing search results for "{query}":</p>
          <div className={styles.collectionGrid}>
            {results.map((card) => (
              <Link key={card.id} href={`/cards/${encodeURIComponent(card.id)}`}>
                <CardDisplay {...(card.cardScript as CardDef)} />
              </Link>
            ))}
          </div>
        </ContentPanel>
      </PublicSiteLayout>
    );
  }
};

export default SearchResults;
