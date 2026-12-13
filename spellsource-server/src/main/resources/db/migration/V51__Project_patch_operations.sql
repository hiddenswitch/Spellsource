CREATE FUNCTION spellsource.project_pointer(pointer text) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  parts text[];
BEGIN
  IF pointer IS NULL OR pointer ~ '~([^01]|$)' OR pointer !~ '^/(cards_map|cardsMap|tests_map|testsMap|encounter_spec|encounterSpec)(/|$)' THEN
    RAISE EXCEPTION 'Invalid project pointer %', pointer;
  END IF;
  parts := ARRAY(SELECT replace(replace(segment,'~1','/'),'~0','~')
                 FROM unnest(string_to_array(substr(pointer,2),'/')) AS segment);
  parts[1] := CASE parts[1] WHEN 'cardsMap' THEN 'cards_map' WHEN 'testsMap' THEN 'tests_map'
              WHEN 'encounterSpec' THEN 'encounter_spec' ELSE parts[1] END;
  RETURN parts;
END $$;

CREATE FUNCTION spellsource.apply_project_operations(doc jsonb, operations jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  item jsonb;
  op text;
  dest text[];
  src text[];
  val jsonb;
  parent jsonb;
  leaf text;
  n integer;
BEGIN
  FOR item IN SELECT value FROM jsonb_array_elements(operations) LOOP
    op := item->>'op';
    dest := spellsource.project_pointer(item->>'path');
    val := item->'value';
    IF op IN ('move','copy') THEN
      src := spellsource.project_pointer(item->>'from');
      val := doc;
      FOR i IN 1..cardinality(src) LOOP
        IF jsonb_typeof(val) = 'array' THEN
          IF src[i] !~ '^(0|[1-9][0-9]*)$' THEN RAISE EXCEPTION 'Invalid source index'; END IF;
          val := val -> (src[i]::integer);
        ELSE
          val := val -> src[i];
        END IF;
      END LOOP;
      IF val IS NULL THEN RAISE EXCEPTION 'Missing source %', src; END IF;
      IF op = 'move' THEN
        IF src = dest THEN CONTINUE; END IF;
        IF dest[1:cardinality(src)] = src THEN RAISE EXCEPTION 'Cannot move into a descendant'; END IF;
        doc := doc #- src;
      END IF;
      op := 'add';
    END IF;
    IF op IS NULL OR op NOT IN ('add','replace','remove') OR (op <> 'remove' AND val IS NULL) THEN
      RAISE EXCEPTION 'Invalid project operation %', op;
    END IF;
    parent := doc;
    FOR i IN 1..cardinality(dest)-1 LOOP
      IF jsonb_typeof(parent) = 'array' THEN
        IF dest[i] !~ '^(0|[1-9][0-9]*)$' THEN RAISE EXCEPTION 'Invalid array index'; END IF;
        parent := parent -> (dest[i]::integer);
      ELSE
        parent := parent -> dest[i];
      END IF;
    END LOOP;
    leaf := dest[cardinality(dest)];
    IF jsonb_typeof(parent) = 'array' THEN
      n := jsonb_array_length(parent);
      IF leaf = '-' AND op = 'add' THEN
        dest[cardinality(dest)] := n::text;
      ELSIF leaf !~ '^(0|[1-9][0-9]*)$' OR leaf::integer > n THEN
        RAISE EXCEPTION 'Invalid array index %', leaf;
      END IF;
      IF op = 'add' THEN
        doc := jsonb_insert(doc,dest,val);
        CONTINUE;
      END IF;
    ELSIF jsonb_typeof(parent) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Missing parent for %', dest;
    END IF;
    IF op <> 'add' AND doc #> dest IS NULL THEN RAISE EXCEPTION 'Missing target %', dest; END IF;
    doc := CASE WHEN op = 'remove' THEN doc #- dest ELSE jsonb_set(doc,dest,val) END;
  END LOOP;
  IF jsonb_typeof(doc->'cards_map') IS DISTINCT FROM 'object'
     OR jsonb_typeof(doc->'tests_map') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Project requires cards and tests maps';
  END IF;
  RETURN doc;
END $$;

COMMENT ON FUNCTION spellsource.project_pointer(text) IS '@omit';
COMMENT ON FUNCTION spellsource.apply_project_operations(jsonb,jsonb) IS '@omit';
GRANT EXECUTE ON FUNCTION spellsource.project_pointer(text), spellsource.apply_project_operations(jsonb,jsonb)
TO website, spellsource_authoring_app;

CREATE OR REPLACE FUNCTION spellsource.commit_project_patch(
  project_id uuid,
  expected_base_revision_id uuid,
  cards_patch jsonb,
  encounter_patch jsonb DEFAULT NULL,
  tests_patch jsonb DEFAULT NULL,
  summary text DEFAULT '',
  source text DEFAULT 'USER_EDIT'
) RETURNS spellsource.commit_project_patch_result
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER
AS $$
DECLARE
  doc jsonb;
  v_sub text := auth.subject();
  v_project spellsource.authoring_projects;
  v_base spellsource.authoring_revisions;
  v_head spellsource.authoring_revisions;
  v_proposed_cards jsonb;
  v_proposed_encounter jsonb;
  v_proposed_tests jsonb;
  v_new_rev spellsource.authoring_revisions;
BEGIN
  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;

  SELECT * INTO v_project
    FROM spellsource.authoring_projects p
   WHERE p.id = commit_project_patch.project_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'project not found or access denied';
  END IF;

  SELECT * INTO v_head
    FROM spellsource.authoring_revisions r
   WHERE r.id = v_project.head_revision_id
     AND r.project_id = v_project.id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'project head revision missing';
  END IF;

  SELECT * INTO v_base
    FROM spellsource.authoring_revisions r
   WHERE r.id = coalesce(expected_base_revision_id, v_head.id)
     AND r.project_id = v_project.id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'expected base revision % not found in project', expected_base_revision_id;
  END IF;

  -- A restore replaces every root and cannot preserve intervening edits.
  IF source = 'REVERT' AND v_base.id <> v_head.id THEN
    RETURN (false, false, v_project.id, v_base.id, v_head.id, NULL,
            v_head.revision_number, '[]'::jsonb)::spellsource.commit_project_patch_result;
  END IF;

  v_proposed_encounter := CASE
    WHEN encounter_patch IS NULL THEN v_head.encounter_spec
    WHEN jsonb_typeof(v_head.encounter_spec) = 'object' AND jsonb_typeof(encounter_patch) = 'object'
      THEN v_head.encounter_spec || encounter_patch
    ELSE encounter_patch
  END;
  v_proposed_tests := CASE
    WHEN tests_patch IS NULL THEN v_head.tests_map
    ELSE coalesce(v_head.tests_map, '{}'::jsonb) || tests_patch
  END;

  IF jsonb_typeof(cards_patch) = 'array' AND cards_patch->0->>'path' ~ '^/(cards_map|cardsMap|tests_map|testsMap|encounter_spec|encounterSpec)(/|$)' THEN
    doc := spellsource.apply_project_operations(jsonb_build_object(
      'cards_map',v_head.cards_map,'tests_map',v_proposed_tests,'encounter_spec',v_proposed_encounter),cards_patch);
    v_proposed_cards := doc->'cards_map';
    v_proposed_tests := doc->'tests_map';
    v_proposed_encounter := nullif(doc->'encounter_spec','null'::jsonb);
  ELSE
    v_proposed_cards := spellsource.apply_cards_patch_internal(v_head.cards_map, cards_patch);
    IF v_base.id <> v_head.id AND jsonb_typeof(cards_patch) = 'object' THEN
      v_proposed_cards := spellsource.apply_revision_delta(v_base.cards_map,
        spellsource.apply_cards_patch_internal(v_base.cards_map, cards_patch), v_head.cards_map);
    END IF;
  END IF;

  -- Apply the submitted operations to the locked head.
  INSERT INTO spellsource.authoring_revisions (
    project_id, parent_revision_id, merge_parent_revision_id, revision_number,
    author_sub, source, summary, cards_map, encounter_spec, tests_map, validation_status
  ) VALUES (
    v_project.id, v_head.id, nullif(v_base.id, v_head.id), v_head.revision_number + 1,
    v_sub, coalesce(nullif(btrim(source), ''), 'USER_EDIT'),
    coalesce(summary, ''),
    v_proposed_cards, v_proposed_encounter, v_proposed_tests, 'PENDING'
  )
  RETURNING * INTO v_new_rev;

  UPDATE spellsource.authoring_projects
     SET head_revision_id = v_new_rev.id,
         updated_at = clock_timestamp()
   WHERE id = v_project.id;

  PERFORM pg_notify(
    'spellsource_authoring_revision_v1',
    json_build_object(
      'projectId', v_project.id,
      'revisionId', v_new_rev.id,
      'revisionNumber', v_new_rev.revision_number,
      'autoMerged', v_base.id <> v_head.id
    )::text
  );

  RETURN (
    true, v_base.id <> v_head.id, v_project.id, v_base.id, v_new_rev.id, v_new_rev.id,
    v_new_rev.revision_number, '[]'::jsonb
  )::spellsource.commit_project_patch_result;
END
$$;
