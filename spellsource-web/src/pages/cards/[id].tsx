import type { GetServerSideProps } from "next";
import CardTemplate from "../../templates/card-template";
import type { CardDef } from "../../components/collection/card-display";
import { getPublicCatalogueCard } from "../../server/public-catalogue-card";

export const getServerSideProps: GetServerSideProps = async ({ params }) => {
  const card = await getPublicCatalogueCard(String(params?.id ?? ""));
  return card ? { props: { card } } : { notFound: true };
};

export default function CardPage({ card }: { card: CardDef }) {
  return <CardTemplate data={{ card }} />;
}
