-- The row lock orders successful commits. A transaction publishing several
-- cards advances the clock once, even when its deferred triggers run separately.
CREATE TABLE spellsource.content_clock (
  singleton boolean PRIMARY KEY CHECK (singleton),
  version numeric(39,0) NOT NULL CHECK (version BETWEEN 1 AND 170141183460469231731687303715884105727),
  writer xid8 NOT NULL
);
INSERT INTO spellsource.content_clock VALUES (true, 1, pg_current_xact_id());

CREATE TABLE spellsource.published_card_history (
  card_id text NOT NULL,
  version numeric(39,0) NOT NULL,
  card_script jsonb,
  created_by text,
  PRIMARY KEY (card_id, version)
);
-- Protect the migration baseline from concurrent changes to publication pointers.
LOCK TABLE spellsource.published_cards IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO spellsource.published_card_history
SELECT p.id, 1, c.card_script, c.created_by
FROM spellsource.published_cards p JOIN spellsource.cards c USING (succession);

ALTER TABLE spellsource.published_card_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.content_clock ENABLE ROW LEVEL SECURITY;
CREATE POLICY published_history_read ON spellsource.published_card_history FOR SELECT USING (true);
CREATE POLICY content_clock_read ON spellsource.content_clock FOR SELECT USING (true);
GRANT SELECT ON spellsource.content_clock, spellsource.published_card_history TO website;

CREATE FUNCTION spellsource.record_published_card_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  cutoff numeric;
  script jsonb;
  owner_id text;
BEGIN
  UPDATE spellsource.content_clock
     SET version = version + CASE WHEN writer = pg_current_xact_id() THEN 0 ELSE 1 END,
         writer = pg_current_xact_id()
   WHERE singleton RETURNING version INTO STRICT cutoff;
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND OLD.id <> NEW.id) THEN
    INSERT INTO spellsource.published_card_history VALUES (OLD.id, cutoff, NULL, NULL)
    ON CONFLICT (card_id, version) DO UPDATE SET card_script = NULL, created_by = NULL;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT c.card_script, c.created_by INTO STRICT script, owner_id FROM spellsource.cards c WHERE c.succession = NEW.succession AND c.id = NEW.id;
    INSERT INTO spellsource.published_card_history VALUES (NEW.id, cutoff, script, owner_id)
    ON CONFLICT (card_id, version) DO UPDATE SET card_script = excluded.card_script, created_by = excluded.created_by;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION spellsource.record_published_card_version() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER record_published_card_version
AFTER INSERT OR UPDATE OR DELETE ON spellsource.published_cards
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION spellsource.record_published_card_version();

CREATE FUNCTION spellsource.published_cards_at(cutoff numeric)
RETURNS TABLE(card_id text, card_script jsonb, created_by text)
LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT latest.card_id, latest.card_script, latest.created_by FROM (
    SELECT DISTINCT ON (h.card_id) h.card_id, h.card_script, h.created_by
    FROM spellsource.published_card_history h
    WHERE h.version <= cutoff
    ORDER BY h.card_id, h.version DESC
  ) latest WHERE latest.card_script IS NOT NULL ORDER BY latest.card_id COLLATE "C"
$$;
GRANT EXECUTE ON FUNCTION spellsource.published_cards_at(numeric) TO website, admin;
