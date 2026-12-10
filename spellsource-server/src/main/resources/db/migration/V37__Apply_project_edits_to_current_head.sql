-- Legacy callers submit object snapshots; carry only their changed fields
-- onto the current head. RFC 6902 callers already specify exact operations.
CREATE FUNCTION spellsource.apply_revision_delta(base jsonb, proposed jsonb, head jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  result jsonb;
  k text;
BEGIN
  IF proposed IS NOT DISTINCT FROM base THEN RETURN head; END IF;
  IF jsonb_typeof(proposed) IS DISTINCT FROM 'object'
     OR jsonb_typeof(head) IS DISTINCT FROM 'object' THEN RETURN proposed; END IF;
  result := head;
  FOR k IN SELECT jsonb_object_keys(proposed) UNION SELECT jsonb_object_keys(
    CASE WHEN jsonb_typeof(base) = 'object' THEN base ELSE '{}'::jsonb END)
  LOOP
    IF (base -> k) IS DISTINCT FROM (proposed -> k) THEN
      IF proposed ? k THEN
        result := jsonb_set(result, ARRAY[k], spellsource.apply_revision_delta(base -> k, proposed -> k, head -> k));
      ELSE
        result := result - k;
      END IF;
    END IF;
  END LOOP;
  RETURN result;
END
$$;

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

  v_proposed_cards := spellsource.apply_cards_patch_internal(v_head.cards_map, cards_patch);
  IF v_base.id <> v_head.id AND jsonb_typeof(cards_patch) = 'object' THEN
    v_proposed_cards := spellsource.apply_revision_delta(v_base.cards_map,
      spellsource.apply_cards_patch_internal(v_base.cards_map, cards_patch), v_head.cards_map);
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

GRANT EXECUTE ON FUNCTION spellsource.apply_revision_delta(jsonb,jsonb,jsonb)
TO website, spellsource_authoring_app;
