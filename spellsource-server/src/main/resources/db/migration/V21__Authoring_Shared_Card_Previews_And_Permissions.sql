-- V21: Playable Shared Card Previews (#1960) with Strict Zero-Trust RLS Project Permissions
-- Adds opt-in project sharing (`is_shared`, `shared_card_key`, `forked_from_project_id`),
-- read-only shared card preview lookup (`get_shared_authoring_card`), owner-only share
-- toggling (`set_authoring_project_sharing`), and authenticated non-owner fork creation
-- (`fork_shared_authoring_project`).

ALTER TABLE spellsource.authoring_projects
  ADD COLUMN IF NOT EXISTS is_shared boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS shared_card_key text,
  ADD COLUMN IF NOT EXISTS forked_from_project_id uuid REFERENCES spellsource.authoring_projects(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_authoring_projects_shared
  ON spellsource.authoring_projects(id)
  WHERE is_shared = true AND is_archived = false;

DO $$
BEGIN
  CREATE TYPE spellsource.shared_authoring_card_preview AS (
    project_id uuid,
    project_title text,
    scope text,
    head_revision_id uuid,
    revision_number integer,
    card_key text,
    card_desc jsonb,
    cards_map jsonb,
    is_shared boolean,
    can_edit_project boolean,
    viewer_authenticated boolean
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

GRANT USAGE ON TYPE spellsource.shared_authoring_card_preview TO PUBLIC, website, spellsource_authoring_app, admin;

-- Controlled read-only lookup for shared card previews (#1960).
-- Never leaks private (`is_shared = false`) projects to anonymous callers or non-members.
CREATE OR REPLACE FUNCTION spellsource.get_shared_authoring_card(
  p_project_id uuid,
  p_card_key text DEFAULT NULL
) RETURNS spellsource.shared_authoring_card_preview
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, spellsource, auth
AS $$
DECLARE
  v_caller_sub text := (SELECT auth.subject());
  v_proj spellsource.authoring_projects;
  v_rev spellsource.authoring_revisions;
  v_is_owner boolean := false;
  v_member_role text := NULL;
  v_can_view boolean := false;
  v_can_edit boolean := false;
  v_resolved_key text;
  v_entry jsonb;
  v_card_desc jsonb;
  v_result spellsource.shared_authoring_card_preview;
BEGIN
  IF p_project_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT p.* INTO v_proj
    FROM spellsource.authoring_projects p
   WHERE p.id = p_project_id
     AND p.is_archived = false;

  IF NOT FOUND OR v_proj.head_revision_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_caller_sub IS NOT NULL THEN
    v_is_owner := (v_proj.owner_sub = v_caller_sub);
    IF NOT v_is_owner THEN
      SELECT m.role INTO v_member_role
        FROM spellsource.authoring_project_members m
       WHERE m.project_id = v_proj.id
         AND m.user_sub = v_caller_sub;
    END IF;
  END IF;

  v_can_edit := v_is_owner OR (v_member_role IN ('OWNER', 'EDITOR'));
  v_can_view := v_proj.is_shared OR v_is_owner OR (v_member_role IS NOT NULL);

  IF NOT v_can_view THEN
    RETURN NULL;
  END IF;

  SELECT r.* INTO v_rev
    FROM spellsource.authoring_revisions r
   WHERE r.id = v_proj.head_revision_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF p_card_key IS NOT NULL AND btrim(p_card_key) <> '' AND (v_rev.cards_map ? btrim(p_card_key)) THEN
    v_resolved_key := btrim(p_card_key);
  ELSIF v_proj.shared_card_key IS NOT NULL AND (v_rev.cards_map ? v_proj.shared_card_key) THEN
    v_resolved_key := v_proj.shared_card_key;
  ELSE
    SELECT k INTO v_resolved_key
      FROM jsonb_object_keys(v_rev.cards_map) AS k
     ORDER BY CASE WHEN k LIKE 'hero_%' OR k LIKE 'class_%' THEN 1 ELSE 0 END, k
     LIMIT 1;
  END IF;

  IF v_resolved_key IS NULL THEN
    RETURN NULL;
  END IF;

  v_entry := v_rev.cards_map -> v_resolved_key;
  v_card_desc := coalesce(v_entry -> 'cardDesc', v_entry);

  v_result.project_id := v_proj.id;
  v_result.project_title := v_proj.title;
  v_result.scope := v_proj.scope;
  v_result.head_revision_id := v_rev.id;
  v_result.revision_number := v_rev.revision_number;
  v_result.card_key := v_resolved_key;
  v_result.card_desc := v_card_desc;
  v_result.cards_map := v_rev.cards_map;
  v_result.is_shared := v_proj.is_shared;
  v_result.can_edit_project := v_can_edit;
  v_result.viewer_authenticated := (v_caller_sub IS NOT NULL);
  RETURN v_result;
END
$$;

-- Owner-only mutation to publish or unpublish a shared card preview.
CREATE OR REPLACE FUNCTION spellsource.set_authoring_project_sharing(
  p_project_id uuid,
  p_is_shared boolean,
  p_shared_card_key text DEFAULT NULL
) RETURNS spellsource.authoring_projects
  LANGUAGE plpgsql
  VOLATILE
  SECURITY INVOKER
  SET search_path = pg_catalog, public, spellsource, auth
AS $$
DECLARE
  v_caller_sub text := (SELECT auth.subject());
  v_updated spellsource.authoring_projects;
BEGIN
  IF v_caller_sub IS NULL THEN
    RAISE EXCEPTION 'Authentication required to change project sharing'
      USING ERRCODE = '42501';
  END IF;

  UPDATE spellsource.authoring_projects p
     SET is_shared = coalesce(p_is_shared, false),
         shared_card_key = CASE
           WHEN p_shared_card_key IS NOT NULL AND btrim(p_shared_card_key) <> ''
             THEN btrim(p_shared_card_key)
           ELSE p.shared_card_key
         END,
         updated_at = clock_timestamp()
   WHERE p.id = p_project_id
     AND p.owner_sub = v_caller_sub
     AND p.is_archived = false
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only the project owner can change sharing settings'
      USING ERRCODE = '42501';
  END IF;

  RETURN v_updated;
END
$$;

-- Authenticated fork of a shared authoring project/card into the caller's own workspace.
CREATE OR REPLACE FUNCTION spellsource.fork_shared_authoring_project(
  p_source_project_id uuid,
  p_card_key text DEFAULT NULL,
  p_new_title text DEFAULT NULL
) RETURNS spellsource.authoring_projects
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, spellsource, auth
AS $$
DECLARE
  v_caller_sub text := (SELECT auth.subject());
  v_preview spellsource.shared_authoring_card_preview;
  v_fork_title text;
  v_slug text;
  v_new_proj spellsource.authoring_projects;
  v_new_rev_id uuid := gen_random_uuid();
BEGIN
  IF v_caller_sub IS NULL THEN
    RAISE EXCEPTION 'Authentication required to fork shared card'
      USING ERRCODE = '42501';
  END IF;

  v_preview := spellsource.get_shared_authoring_card(p_source_project_id, p_card_key);
  IF v_preview.project_id IS NULL THEN
    RAISE EXCEPTION 'Shared authoring project not found or private'
      USING ERRCODE = '42501';
  END IF;

  v_fork_title := left(
    btrim(coalesce(nullif(btrim(p_new_title), ''), coalesce(v_preview.card_desc ->> 'name', v_preview.project_title) || ' (Fork)')),
    200
  );
  v_slug := lower(regexp_replace(v_fork_title, '[^a-zA-Z0-9]+', '-', 'g'));
  v_slug := trim(both '-' from v_slug);
  IF v_slug = '' THEN
    v_slug := 'shared-fork';
  END IF;
  v_slug := left(v_slug, 120) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

  INSERT INTO spellsource.authoring_projects (
    owner_sub,
    slug,
    title,
    scope,
    head_revision_id,
    forked_from_project_id,
    is_shared,
    shared_card_key
  ) VALUES (
    v_caller_sub,
    v_slug,
    v_fork_title,
    coalesce(v_preview.scope, 'SINGLE_CARD'),
    v_new_rev_id,
    v_preview.project_id,
    false,
    v_preview.card_key
  )
  RETURNING * INTO v_new_proj;

  INSERT INTO spellsource.authoring_revisions (
    id,
    project_id,
    parent_revision_id,
    revision_number,
    author_sub,
    source,
    summary,
    cards_map,
    validation_status
  ) VALUES (
    v_new_rev_id,
    v_new_proj.id,
    NULL,
    1,
    v_caller_sub,
    'IMPORT',
    'Forked from shared card ' || coalesce(v_preview.card_key, ''),
    coalesce(v_preview.cards_map, jsonb_build_object(
      v_preview.card_key,
      jsonb_build_object('cardKey', v_preview.card_key, 'cardDesc', v_preview.card_desc)
    )),
    'PASSED'
  );

  RETURN v_new_proj;
END
$$;

GRANT EXECUTE ON FUNCTION
  spellsource.get_shared_authoring_card(uuid, text),
  spellsource.set_authoring_project_sharing(uuid, boolean, text),
  spellsource.fork_shared_authoring_project(uuid, text, text)
TO website, spellsource_authoring_app, admin;
