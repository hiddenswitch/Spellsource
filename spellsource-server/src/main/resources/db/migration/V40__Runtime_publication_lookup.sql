-- Join exact history rows to release entries. Legacy publications (including a
-- later replacement of an authored card) intentionally have no release binding.
CREATE TABLE spellsource.publication_cards (
  card_id text NOT NULL,
  version numeric(39,0) NOT NULL,
  publication_id uuid NOT NULL REFERENCES spellsource.authoring_publications(request_id),
  card_key text NOT NULL,
  PRIMARY KEY (card_id, version),
  FOREIGN KEY (card_id, version) REFERENCES spellsource.published_card_history(card_id, version)
);
ALTER TABLE spellsource.publication_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.publication_cards FORCE ROW LEVEL SECURITY;
REVOKE ALL ON spellsource.publication_cards FROM PUBLIC, website, spellsource_authoring_app;
CREATE FUNCTION spellsource.index_publication_cards() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO spellsource.publication_cards(card_id, version, publication_id, card_key)
  SELECT value, NEW.content_version, NEW.request_id, key
  FROM jsonb_each_text(NEW.result -> 'cardIds');
  RETURN NULL;
END
$$;
CREATE TRIGGER index_publication_cards AFTER INSERT ON spellsource.authoring_publications
FOR EACH ROW EXECUTE FUNCTION spellsource.index_publication_cards();

INSERT INTO spellsource.publication_cards
SELECT k.value, p.content_version, p.request_id, k.key
FROM spellsource.authoring_publications p, jsonb_each_text(p.result -> 'cardIds') k;
