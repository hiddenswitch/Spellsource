-- Follow local references in the exact immutable revision, including cycles once.
CREATE FUNCTION spellsource.authoring_references(node jsonb)
RETURNS TABLE(kind text, name text) LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE item record; child jsonb;
BEGIN
  IF jsonb_typeof(node)='array' THEN
    FOR child IN SELECT value FROM jsonb_array_elements(node) LOOP
      RETURN QUERY SELECT * FROM spellsource.authoring_references(child);
    END LOOP;
  ELSIF jsonb_typeof(node)='object' THEN
    IF node->>'class'='ScriptSpell' AND node->>'description' LIKE '%/%' THEN
      RETURN QUERY SELECT 'module'::text, regexp_replace(node->>'description','/[^/]*$','');
    END IF;
    FOR item IN SELECT * FROM jsonb_each(node) LOOP
      IF item.key IN ('card','cards','cardId','cardIds') THEN
        IF jsonb_typeof(item.value)='string' THEN
          RETURN QUERY SELECT 'card'::text,item.value #>> '{}';
        ELSIF jsonb_typeof(item.value)='array' THEN
          RETURN QUERY SELECT 'card'::text,value #>> '{}' FROM jsonb_array_elements(item.value)
            WHERE jsonb_typeof(value)='string';
        END IF;
      END IF;
      RETURN QUERY SELECT * FROM spellsource.authoring_references(item.value);
    END LOOP;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION spellsource.authoring_references(jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION spellsource.publish_authoring_revision(
  project_id uuid, revision_id uuid, card_keys text[], request_id uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE
  caller text := auth.subject();
  project spellsource.authoring_projects;
  revision spellsource.authoring_revisions;
  receipt spellsource.authoring_publications;
  keys text[];
  release_keys text[];
  modules jsonb;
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
  WITH RECURSIVE dependencies(key) AS (
    SELECT unnest(keys)
    UNION
    SELECT target.key FROM dependencies d
    CROSS JOIN LATERAL spellsource.authoring_references(revision.cards_map -> d.key -> 'cardDesc') ref
    JOIN LATERAL jsonb_each(revision.cards_map) target ON
      (ref.kind='card' AND target.key=ref.name) OR
      (ref.kind='module' AND target.value #>> '{scriptModule,moduleId}'=ref.name)
  )
  SELECT array_agg(key ORDER BY key) INTO release_keys FROM dependencies;
  FOREACH k IN ARRAY release_keys LOOP
    entry := revision.cards_map -> k;
    IF jsonb_typeof(entry -> 'cardDesc') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Missing card: %', k; END IF;
    published_id := project.owner_sub || '_' || project.id::text || '_' || k;
    entries := entries || jsonb_build_object(k, entry);
    ids := ids || jsonb_build_object(k, published_id);
  END LOOP;
  SET CONSTRAINTS spellsource.record_published_card_version DEFERRED;
  FOREACH k IN ARRAY release_keys LOOP
    published_id := ids ->> k;
    INSERT INTO spellsource.cards(id, created_by, card_script, is_published)
    VALUES (published_id, project.owner_sub,
      jsonb_set(entries -> k -> 'cardDesc', '{id}', to_jsonb(published_id)), true);
  END LOOP;
  SET CONSTRAINTS spellsource.record_published_card_version IMMEDIATE;
  SET CONSTRAINTS spellsource.record_published_card_version DEFERRED;
  SELECT version INTO STRICT cutoff FROM spellsource.content_clock;
  SELECT jsonb_object_agg(e.value #>> '{scriptModule,moduleId}', ids -> e.key ORDER BY e.key)
    INTO modules FROM jsonb_each(entries) e WHERE e.value #>> '{scriptModule,moduleId}' IS NOT NULL;
  response := jsonb_build_object('contentVersion', cutoff::text, 'cardIds', ids, 'moduleIds', coalesce(modules, '{}'::jsonb));
  INSERT INTO spellsource.authoring_publications
    VALUES (request_id, project.id, revision.id, keys, cutoff, entries, response);
  RETURN response;
END
$$;
REVOKE ALL ON FUNCTION spellsource.publish_authoring_revision(uuid,uuid,text[],uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.publish_authoring_revision(uuid,uuid,text[],uuid) TO website, spellsource_authoring_app;
