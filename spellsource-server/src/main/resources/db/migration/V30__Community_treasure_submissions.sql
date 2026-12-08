-- Review the submitted card as it was saved, even if the author edits the project later.
CREATE TABLE spellsource.rogue_treasure_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id uuid NOT NULL REFERENCES spellsource.authoring_revisions(id) ON DELETE CASCADE,
  card_key text NOT NULL,
  submitted_by varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  card_desc jsonb NOT NULL,
  review_status text NOT NULL DEFAULT 'PENDING' CHECK (review_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (revision_id, card_key)
);

ALTER TABLE spellsource.rogue_treasure_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON spellsource.rogue_treasure_submissions FROM PUBLIC, website, spellsource_authoring_app;
GRANT SELECT ON spellsource.rogue_treasure_submissions TO website, spellsource_authoring_app, admin;
GRANT UPDATE (review_status) ON spellsource.rogue_treasure_submissions TO admin;
CREATE POLICY own_treasure_submissions ON spellsource.rogue_treasure_submissions
  FOR SELECT USING (submitted_by = (SELECT auth.subject()));

CREATE POLICY curator_read ON spellsource.rogue_treasure_submissions
  FOR SELECT TO admin USING (true);
CREATE POLICY curator_review ON spellsource.rogue_treasure_submissions
  FOR UPDATE TO admin USING (true) WITH CHECK (true);

CREATE FUNCTION spellsource.submit_rogue_treasure(p_revision_id uuid, p_card_key text)
RETURNS spellsource.rogue_treasure_submissions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  caller text := auth.subject();
  entry jsonb;
  submitted spellsource.rogue_treasure_submissions;
BEGIN
  SELECT r.cards_map -> p_card_key INTO entry
  FROM spellsource.authoring_revisions r
  JOIN spellsource.authoring_projects p ON p.id = r.project_id
  WHERE r.id = p_revision_id AND p.owner_sub = caller AND NOT p.is_archived;
  IF entry IS NULL THEN
    RAISE EXCEPTION 'Card unavailable for submission' USING ERRCODE = '42501';
  END IF;
  entry := coalesce(entry -> 'cardDesc', entry);
  IF jsonb_typeof(entry) IS DISTINCT FROM 'object' OR nullif(trim(entry ->> 'name'), '') IS NULL THEN
    RAISE EXCEPTION 'Save a named card before submitting it' USING ERRCODE = '22023';
  END IF;
  INSERT INTO spellsource.rogue_treasure_submissions (revision_id, card_key, submitted_by, card_desc)
  VALUES (p_revision_id, p_card_key, caller, entry)
  ON CONFLICT (revision_id, card_key) DO NOTHING;
  SELECT * INTO STRICT submitted FROM spellsource.rogue_treasure_submissions
  WHERE revision_id = p_revision_id AND card_key = p_card_key AND submitted_by = caller;
  RETURN submitted;
END;
$$;
REVOKE ALL ON FUNCTION spellsource.submit_rogue_treasure(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.submit_rogue_treasure(uuid, text) TO website, spellsource_authoring_app, admin;
