-- V55: Durable share-link titles, zero-trust anonymous/signed-in shared conversation & card bundle
-- resolution under FORCE ROW LEVEL SECURITY, share-link acceptance RPC, and thread participant lookup.

-- 1. Persist human-readable share link title in spellsource.authoring_share_links
ALTER TABLE spellsource.authoring_share_links
  ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT 'Shared Item';

-- 2. Controlled zero-trust bundle reader for shared conversations, projects, and artifacts.
--    Validates token non-revocation & expiry inside PostgreSQL; withholds project/thread/messages
--    whenever requires_auth = true and auth.subject() is unauthenticated, while still returning
--    public link header metadata & non-PII conversant avatars for /share/[token] SSR & sign-in gates.
CREATE OR REPLACE FUNCTION spellsource.get_shared_authoring_bundle(
  p_token text,
  p_thread_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, spellsource, keycloak, auth
AS $$
DECLARE
  v_clean_token text := NULLIF(btrim(COALESCE(p_token, '')), '');
  v_caller text := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
  v_link spellsource.authoring_share_links;
  v_proj spellsource.authoring_projects;
  v_rev spellsource.authoring_revisions;
  v_thread spellsource.authoring_chat_threads;
  v_has_thread boolean := false;
  v_target_thread_id uuid := NULL;
  v_link_json jsonb;
  v_participants jsonb := '[]'::jsonb;
  v_cards_map jsonb := '{}'::jsonb;
  v_project_json jsonb := NULL;
  v_thread_json jsonb := NULL;
  v_messages_json jsonb := '[]'::jsonb;
BEGIN
  IF v_clean_token IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT l.* INTO v_link
    FROM spellsource.authoring_share_links l
   WHERE l.token = v_clean_token
     AND l.revoked_at IS NULL
     AND (l.expires_at IS NULL OR l.expires_at > clock_timestamp())
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT p.* INTO v_proj
    FROM spellsource.authoring_projects p
   WHERE p.id = v_link.project_id
     AND p.is_archived = false;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_link.scope = 'THREAD' THEN
    IF p_thread_id IS NOT NULL AND p_thread_id <> v_link.thread_id THEN
      RETURN NULL;
    END IF;
    v_target_thread_id := v_link.thread_id;
  ELSIF v_link.scope = 'PROJECT' THEN
    IF p_thread_id IS NOT NULL THEN
      SELECT t.id INTO v_target_thread_id
        FROM spellsource.authoring_chat_threads t
       WHERE t.id = p_thread_id
         AND t.project_id = v_proj.id
         AND t.is_archived = false;
      IF NOT FOUND THEN
        RETURN NULL;
      END IF;
    ELSE
      v_target_thread_id := COALESCE(
        v_link.thread_id,
        (SELECT t.id
           FROM spellsource.authoring_chat_threads t
          WHERE t.project_id = v_proj.id
            AND t.is_archived = false
          ORDER BY t.updated_at DESC
          LIMIT 1)
      );
    END IF;
  END IF;

  IF v_target_thread_id IS NOT NULL THEN
    SELECT t.* INTO v_thread
      FROM spellsource.authoring_chat_threads t
     WHERE t.id = v_target_thread_id
       AND t.project_id = v_proj.id;
    v_has_thread := FOUND;
  END IF;

  v_link_json := jsonb_build_object(
    'id', v_link.id,
    'token', v_link.token,
    'scope', v_link.scope,
    'projectId', v_link.project_id,
    'threadId', v_link.thread_id,
    'artifactKey', v_link.artifact_key,
    'artifactKind', v_link.artifact_kind,
    'title', COALESCE(
      NULLIF(btrim(v_link.title), ''),
      CASE
        WHEN v_link.scope = 'ARTIFACT' AND v_link.artifact_key IS NOT NULL THEN v_link.artifact_key
        WHEN v_has_thread THEN v_thread.title
        ELSE v_proj.title
      END,
      'Shared Item'
    ),
    'role', v_link.role,
    'requiresAuth', v_link.requires_auth,
    'createdBySub', v_link.created_by_sub,
    'createdAt', to_char(v_link.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'expiresAt', CASE
      WHEN v_link.expires_at IS NULL THEN NULL
      ELSE to_char(v_link.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    END
  );

  SELECT COALESCE(jsonb_agg(row_json ORDER BY role_rank DESC, username ASC), '[]'::jsonb)
    INTO v_participants
    FROM (
      SELECT DISTINCT ON (p.user_sub)
        p.user_sub,
        p.role_rank,
        COALESCE(NULLIF(btrim(u.username), ''), p.user_sub) AS username,
        jsonb_build_object(
          'userSub', p.user_sub,
          'username', COALESCE(NULLIF(btrim(u.username), ''), p.user_sub),
          'displayName', COALESCE(NULLIF(btrim(u.username), ''), 'Designer ' || left(p.user_sub, 6)),
          'role', p.role
        ) AS row_json
      FROM (
        SELECT v_proj.owner_sub::text AS user_sub, 'OWNER'::text AS role, 3 AS role_rank
        UNION ALL
        SELECT tm.user_sub::text AS user_sub,
               tm.role::text AS role,
               CASE WHEN tm.role = 'EDITOR' THEN 2 ELSE 1 END AS role_rank
          FROM spellsource.authoring_thread_members tm
         WHERE v_target_thread_id IS NOT NULL
           AND tm.thread_id = v_target_thread_id
           AND tm.user_sub <> v_proj.owner_sub
      ) p
      LEFT JOIN keycloak.user_entity u ON u.id = p.user_sub
      ORDER BY p.user_sub, p.role_rank DESC
    ) dedup;

  IF v_link.requires_auth AND v_caller IS NULL THEN
    RETURN jsonb_build_object(
      'link', v_link_json,
      'participants', v_participants,
      'requiresSignIn', true,
      'project', NULL,
      'thread', NULL,
      'messages', '[]'::jsonb
    );
  END IF;

  IF v_proj.head_revision_id IS NOT NULL THEN
    SELECT r.* INTO v_rev
      FROM spellsource.authoring_revisions r
     WHERE r.id = v_proj.head_revision_id;
    IF FOUND THEN
      IF v_link.scope = 'ARTIFACT' AND v_link.artifact_key IS NOT NULL THEN
        IF v_rev.cards_map ? v_link.artifact_key THEN
          v_cards_map := jsonb_build_object(v_link.artifact_key, v_rev.cards_map -> v_link.artifact_key);
        ELSE
          v_cards_map := '{}'::jsonb;
        END IF;
      ELSE
        v_cards_map := COALESCE(v_rev.cards_map, '{}'::jsonb);
      END IF;
    END IF;
  END IF;

  IF v_has_thread THEN
    v_thread_json := jsonb_build_object(
      'id', v_thread.id,
      'projectId', v_thread.project_id,
      'createdBySub', v_thread.created_by_sub,
      'title', v_thread.title,
      'activeRevisionId', v_thread.active_revision_id,
      'generationContextJson', jsonb_build_object(
        'badges', COALESCE(v_thread.generation_context_json -> 'badges', '{}'::jsonb)
      ),
      'isArchived', v_thread.is_archived,
      'createdAt', to_char(v_thread.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'updatedAt', to_char(v_thread.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    );

    IF v_link.scope IN ('THREAD', 'PROJECT') THEN
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', m.id,
            'threadId', m.thread_id,
            'projectId', m.project_id,
            'authorSub', m.author_sub,
            'role', m.role,
            'partsJson', m.parts_json,
            'producedRevisionId', m.produced_revision_id,
            'modelId', m.model_id,
            'promptTokens', m.prompt_tokens,
            'completionTokens', m.completion_tokens,
            'status', m.status,
            'createdAt', to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          )
          ORDER BY m.created_at ASC, m.id ASC
        ),
        '[]'::jsonb
      )
      INTO v_messages_json
      FROM spellsource.authoring_chat_messages m
      WHERE m.thread_id = v_thread.id;
    END IF;
  END IF;

  v_project_json := jsonb_build_object(
    'id', v_proj.id,
    'ownerSub', v_proj.owner_sub,
    'slug', v_proj.slug,
    'title', v_proj.title,
    'scope', v_proj.scope,
    'headRevisionId', v_proj.head_revision_id,
    'defaultStyleSheetArtHash', v_proj.default_style_sheet_art_hash,
    'defaultPaletteHexes', v_proj.default_palette_hexes,
    'isShared', true,
    'sharedCardKey', COALESCE(v_link.artifact_key, v_proj.shared_card_key),
    'isArchived', v_proj.is_archived,
    'createdAt', to_char(v_proj.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt', to_char(v_proj.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'chatThread', v_thread_json,
    'threads', CASE WHEN v_thread_json IS NOT NULL THEN jsonb_build_array(v_thread_json) ELSE '[]'::jsonb END,
    'headRevision', CASE
      WHEN v_rev.id IS NOT NULL THEN jsonb_build_object(
        'id', v_rev.id,
        'projectId', v_rev.project_id,
        'revisionNumber', v_rev.revision_number,
        'authorSub', v_rev.author_sub,
        'source', v_rev.source,
        'summary', v_rev.summary,
        'cardsMap', v_cards_map,
        'encounterSpec', v_rev.encounter_spec,
        'testsMap', '{}'::jsonb,
        'validationStatus', v_rev.validation_status,
        'createdAt', to_char(v_rev.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
      ELSE NULL
    END
  );

  RETURN jsonb_build_object(
    'link', v_link_json,
    'participants', v_participants,
    'requiresSignIn', false,
    'project', v_project_json,
    'thread', v_thread_json,
    'messages', v_messages_json
  );
END
$$;
REVOKE ALL ON FUNCTION spellsource.get_shared_authoring_bundle(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.get_shared_authoring_bundle(text, uuid) TO website, spellsource_authoring_app;

-- 3. Authenticated share-link membership claim RPC so non-owner recipients can join authoring_thread_members
--    without weakening direct INSERT RLS (and without colliding with authoring-agent Mutation.acceptAuthoringShareLink).
CREATE OR REPLACE FUNCTION spellsource.claim_authoring_share_link_membership(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, spellsource, keycloak, auth
AS $$
DECLARE
  v_caller text := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
  v_clean_token text := NULLIF(btrim(COALESCE(p_token, '')), '');
  v_link spellsource.authoring_share_links;
  v_proj spellsource.authoring_projects;
  v_effective_role text;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Sign in required to accept a share link.'
      USING ERRCODE = '42501';
  END IF;

  SELECT l.* INTO v_link
    FROM spellsource.authoring_share_links l
   WHERE l.token = v_clean_token
     AND l.revoked_at IS NULL
     AND (l.expires_at IS NULL OR l.expires_at > clock_timestamp())
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Share link is invalid or has been revoked.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT p.* INTO v_proj
    FROM spellsource.authoring_projects p
   WHERE p.id = v_link.project_id
     AND p.is_archived = false;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Shared project is unavailable.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_caller = v_proj.owner_sub THEN
    v_effective_role := 'OWNER';
  ELSE
    v_effective_role := v_link.role;
    IF v_link.scope = 'THREAD' AND v_link.thread_id IS NOT NULL THEN
      INSERT INTO spellsource.authoring_thread_members (
        thread_id, project_id, user_sub, project_owner_sub, role, invited_by_sub
      )
      VALUES (
        v_link.thread_id, v_link.project_id, v_caller, v_proj.owner_sub, v_link.role, v_link.created_by_sub
      )
      ON CONFLICT (thread_id, user_sub) DO UPDATE
        SET role = CASE
          WHEN spellsource.authoring_thread_members.role = 'EDITOR' OR EXCLUDED.role = 'EDITOR' THEN 'EDITOR'
          ELSE 'VIEWER'
        END;
    ELSIF v_link.scope = 'PROJECT' THEN
      INSERT INTO spellsource.authoring_project_members (project_id, user_sub, role)
      VALUES (v_link.project_id, v_caller, v_link.role)
      ON CONFLICT (project_id, user_sub) DO UPDATE
        SET role = CASE
          WHEN spellsource.authoring_project_members.role IN ('OWNER', 'EDITOR') THEN spellsource.authoring_project_members.role
          WHEN EXCLUDED.role = 'EDITOR' THEN 'EDITOR'
          ELSE 'VIEWER'
        END;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'role', v_effective_role,
    'bundle', spellsource.get_shared_authoring_bundle(v_clean_token, v_link.thread_id)
  );
END
$$;
REVOKE ALL ON FUNCTION spellsource.claim_authoring_share_link_membership(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.claim_authoring_share_link_membership(text) TO website, spellsource_authoring_app;

-- 4. Thread participant & metadata lookup for any authorized thread member or owner.
CREATE OR REPLACE FUNCTION spellsource.get_authoring_thread_participants(p_thread_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, spellsource, keycloak, auth
AS $$
DECLARE
  v_caller text := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
  v_thread spellsource.authoring_chat_threads;
  v_proj spellsource.authoring_projects;
  v_allowed boolean := false;
  v_participants jsonb := '[]'::jsonb;
BEGIN
  IF v_caller IS NULL OR p_thread_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT t.* INTO v_thread
    FROM spellsource.authoring_chat_threads t
   WHERE t.id = p_thread_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT p.* INTO v_proj
    FROM spellsource.authoring_projects p
   WHERE p.id = v_thread.project_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_allowed := (v_proj.owner_sub = v_caller)
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members pm
       WHERE pm.project_id = v_proj.id AND pm.user_sub = v_caller
    )
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_thread_members tm
       WHERE tm.thread_id = v_thread.id AND tm.user_sub = v_caller
    );

  IF NOT v_allowed THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(row_json ORDER BY role_rank DESC, username ASC), '[]'::jsonb)
    INTO v_participants
    FROM (
      SELECT DISTINCT ON (p.user_sub)
        p.user_sub,
        p.role_rank,
        COALESCE(NULLIF(btrim(u.username), ''), p.user_sub) AS username,
        jsonb_build_object(
          'userSub', p.user_sub,
          'username', COALESCE(NULLIF(btrim(u.username), ''), p.user_sub),
          'displayName', COALESCE(NULLIF(btrim(u.username), ''), 'Designer ' || left(p.user_sub, 6)),
          'role', p.role
        ) AS row_json
      FROM (
        SELECT v_proj.owner_sub::text AS user_sub, 'OWNER'::text AS role, 3 AS role_rank
        UNION ALL
        SELECT tm.user_sub::text AS user_sub,
               tm.role::text AS role,
               CASE WHEN tm.role = 'EDITOR' THEN 2 ELSE 1 END AS role_rank
          FROM spellsource.authoring_thread_members tm
         WHERE tm.thread_id = v_thread.id
           AND tm.user_sub <> v_proj.owner_sub
      ) p
      LEFT JOIN keycloak.user_entity u ON u.id = p.user_sub
      ORDER BY p.user_sub, p.role_rank DESC
    ) dedup;

  RETURN jsonb_build_object(
    'threadId', v_thread.id,
    'projectId', v_proj.id,
    'ownerSub', v_proj.owner_sub,
    'title', v_thread.title,
    'participants', v_participants
  );
END
$$;
REVOKE ALL ON FUNCTION spellsource.get_authoring_thread_participants(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.get_authoring_thread_participants(uuid) TO website, spellsource_authoring_app;

-- 5. Extend get_shared_authoring_card so OpenGraph card preview PNGs (/api/try/card-image)
--    also resolve for projects shared via active authoring_share_links or authoring_thread_members.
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
  v_caller_sub text := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
  v_proj spellsource.authoring_projects;
  v_rev spellsource.authoring_revisions;
  v_is_owner boolean := false;
  v_member_role text := NULL;
  v_has_active_share_link boolean := false;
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
      IF v_member_role IS NULL THEN
        SELECT tm.role INTO v_member_role
          FROM spellsource.authoring_thread_members tm
         WHERE tm.project_id = v_proj.id
           AND tm.user_sub = v_caller_sub
         ORDER BY CASE WHEN tm.role = 'EDITOR' THEN 0 ELSE 1 END
         LIMIT 1;
      END IF;
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM spellsource.authoring_share_links l
     WHERE l.project_id = v_proj.id
       AND l.revoked_at IS NULL
       AND (l.expires_at IS NULL OR l.expires_at > clock_timestamp())
       AND (NOT l.requires_auth OR v_caller_sub IS NOT NULL)
       AND (
         l.scope IN ('THREAD', 'PROJECT')
         OR (
           l.scope = 'ARTIFACT'
           AND (p_card_key IS NULL OR btrim(p_card_key) = '' OR l.artifact_key = btrim(p_card_key))
         )
       )
  ) INTO v_has_active_share_link;

  v_can_edit := v_is_owner OR (v_member_role IN ('OWNER', 'EDITOR'));
  v_can_view := v_proj.is_shared OR v_is_owner OR (v_member_role IS NOT NULL) OR v_has_active_share_link;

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
  v_result.is_shared := (v_proj.is_shared OR v_has_active_share_link);
  v_result.can_edit_project := v_can_edit;
  v_result.viewer_authenticated := (v_caller_sub IS NOT NULL);
  RETURN v_result;
END
$$;
