-- Server-only release receipts keep the exact selected entries (including code)
-- outside the public card catalogue and survive subsequent edits.
CREATE TABLE spellsource.authoring_publications (
  request_id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  card_keys text[] NOT NULL,
  content_version numeric(39,0) NOT NULL,
  entries jsonb NOT NULL,
  result jsonb NOT NULL
);
ALTER TABLE spellsource.authoring_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_publications FORCE ROW LEVEL SECURITY;
REVOKE ALL ON spellsource.authoring_publications FROM PUBLIC, website, spellsource_authoring_app;

CREATE FUNCTION spellsource.publish_authoring_revision(
  project_id uuid, revision_id uuid, card_keys text[], request_id uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE
  caller text := auth.subject();
  project spellsource.authoring_projects;
  revision spellsource.authoring_revisions;
  receipt spellsource.authoring_publications;
  keys text[];
  k text;
  entry jsonb;
  entries jsonb := '{}'::jsonb;
  ids jsonb := '{}'::jsonb;
  published_id text;
  cutoff numeric;
  response jsonb;
BEGIN
  SELECT p.* INTO project FROM spellsource.authoring_projects p
   WHERE p.id = project_id AND NOT p.is_archived
     AND (p.owner_sub = caller OR EXISTS (
       SELECT FROM spellsource.authoring_project_members m WHERE m.project_id = p.id
         AND m.user_sub = caller AND m.role IN ('OWNER','EDITOR')))
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project unavailable for publication' USING ERRCODE='42501'; END IF;

  SELECT array_agg(DISTINCT key ORDER BY key) INTO keys FROM unnest(card_keys) key;
  IF cardinality(keys) IS NULL OR request_id IS NULL THEN RAISE EXCEPTION 'Select cards and provide a request ID'; END IF;
  SELECT r.* INTO receipt FROM spellsource.authoring_publications r
    WHERE r.request_id = publish_authoring_revision.request_id;
  IF FOUND THEN
    IF receipt.project_id <> project.id OR receipt.revision_id IS DISTINCT FROM revision_id OR receipt.card_keys <> keys THEN
      RAISE EXCEPTION 'Publication request ID already used';
    END IF;
    RETURN receipt.result;
  END IF;
  SELECT r.* INTO STRICT revision FROM spellsource.authoring_revisions r
    WHERE r.project_id = project.id AND r.id = revision_id;
  FOREACH k IN ARRAY keys LOOP
    entry := revision.cards_map -> k;
    IF jsonb_typeof(entry -> 'cardDesc') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Missing card: %', k; END IF;
    published_id := project.owner_sub || '_' || project.id::text || '_' || k;
    entries := entries || jsonb_build_object(k, entry);
    ids := ids || jsonb_build_object(k, published_id);
  END LOOP;
  FOREACH k IN ARRAY keys LOOP
    published_id := ids ->> k;
    INSERT INTO spellsource.cards(id, created_by, card_script, is_published)
    VALUES (published_id, project.owner_sub,
      jsonb_set(entries -> k -> 'cardDesc', '{id}', to_jsonb(published_id)), true);
  END LOOP;
  SET CONSTRAINTS spellsource.record_published_card_version IMMEDIATE;
  SELECT version INTO STRICT cutoff FROM spellsource.content_clock;
  response := jsonb_build_object('contentVersion', cutoff::text, 'cardIds', ids);
  INSERT INTO spellsource.authoring_publications
    VALUES (request_id, project.id, revision.id, keys, cutoff, entries, response);
  RETURN response;
END
$$;
REVOKE ALL ON FUNCTION spellsource.publish_authoring_revision(uuid,uuid,text[],uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.publish_authoring_revision(uuid,uuid,text[],uuid) TO website, spellsource_authoring_app;
