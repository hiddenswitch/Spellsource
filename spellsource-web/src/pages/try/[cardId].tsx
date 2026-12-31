import type { GetServerSideProps, NextApiRequest } from "next";
import React from "react";
import MatchReply from "../../components/authoring/MatchReply";
import PublicSiteLayout from "../../components/public-site-layout";
import * as styles from "../../components/public-site-layout.module.scss";
import { previewDescription } from "../../lib/card-face/hand-entity";
import { HandCardImage } from "../../lib/card-face/hand-card-image";
import { SPELLSOURCE_ORIGIN } from "../../lib/seo";
import { resolveTryCard } from "../../server/try-card";

type Props = { cardId: string; projectId: string | null; name: string; description: string; baseManaCost: number };

export const getServerSideProps: GetServerSideProps<Props> = async ({ params, query, req, res }) => {
  const cardId = params?.cardId;
  if (query.projectId !== undefined) res.setHeader("Cache-Control", "private, no-store");
  if (typeof cardId !== "string" || !cardId || Array.isArray(query.projectId)) return { notFound: true };
  const projectId = query.projectId ?? null;
  const card = await resolveTryCard(req as NextApiRequest, cardId, projectId);
  if (!card) return { notFound: true };
  // A play link needs no other draft definitions, player credentials or editor data.
  const description = previewDescription(card.description || "", card.type === "SPELL" || card.type === "HERO_POWER");
  return { props: { cardId, projectId, name: card.name || cardId, description, baseManaCost: card.baseManaCost ?? 0 } };
};

export default function TryCard({ cardId, projectId, name, description, baseManaCost }: Props) {
  const project = projectId ? "projectId=" + encodeURIComponent(projectId) : "";
  const imageUrl = "/api/try/card-image?cardId=" + encodeURIComponent(cardId) + (project && "&" + project);
  const path = "/try/" + encodeURIComponent(cardId) + (project && "?" + project);
  return (
    <PublicSiteLayout title={name + " | Spellsource"} description={description} noindex={Boolean(projectId)}
      canonicalUrl={SPELLSOURCE_ORIGIN + path} image={SPELLSOURCE_ORIGIN + imageUrl} imageAlt={name}
      imageWidth={496} imageHeight={760}>
      <article className={styles.sharedCard}>
        <header>
          <h1 className="visually-hidden">{name}</h1>
          <HandCardImage card={{ id: cardId, name, baseManaCost }} imageUrl={imageUrl} maxWidth={248} />
          {description && <p className="visually-hidden">{description}</p>}
        </header>
        <MatchReply key={path} setup={{ kind: "shared-card", projectId, cardKey: cardId }} label="Play this card" />
      </article>
    </PublicSiteLayout>
  );
}
