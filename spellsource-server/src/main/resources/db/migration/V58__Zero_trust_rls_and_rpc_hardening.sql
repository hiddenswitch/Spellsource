-- V58: Zero-Trust PostgreSQL RLS, composite FK integrity, column-guard triggers, and SECURITY DEFINER hardening.

-- 1. Fix `spellsource.is_guest_subject` so '_' is matched literally (`^guest_`) rather than as an ILIKE single-char wildcard.
CREATE OR REPLACE FUNCTION spellsource.is_guest_subject(p_sub text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, spellsource, keycloak
AS $$
  SELECT p_sub IS NOT NULL AND btrim(p_sub) <> '' AND (
    EXISTS (
      SELECT 1 FROM spellsource.guests g
      WHERE g.user_id = btrim(p_sub)
    )
    OR EXISTS (
      SELECT 1 FROM keycloak.user_entity u
      WHERE u.id = btrim(p_sub)
        AND u.username ~* '^guest_'
    )
  );
$$;
REVOKE ALL ON FUNCTION spellsource.is_guest_subject(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.is_guest_subject(text) TO website, spellsource_authoring_app;

-- 2. Close unauthenticated `starts_with(id, '') = TRUE` write/delete vulnerability on `spellsource.published_cards`
--    and enforce FORCE ROW LEVEL SECURITY across legacy & authoring RLS tables.
ALTER TABLE spellsource.published_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.published_cards FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON spellsource.published_cards TO website, spellsource_authoring_app;

DROP POLICY IF EXISTS website_edit ON spellsource.published_cards;
CREATE POLICY website_edit ON spellsource.published_cards
  AS PERMISSIVE
  FOR ALL
  USING (
    COALESCE(NULLIF(btrim((SELECT auth.subject())), ''), NULLIF(btrim(spellsource.get_user_id()), '')) IS NOT NULL
    AND NOT spellsource.is_guest_subject(
      COALESCE(NULLIF(btrim((SELECT auth.subject())), ''), NULLIF(btrim(spellsource.get_user_id()), ''))
    )
    AND starts_with(
      id,
      COALESCE(NULLIF(btrim((SELECT auth.subject())), ''), NULLIF(btrim(spellsource.get_user_id()), ''))
    )
  )
  WITH CHECK (
    COALESCE(NULLIF(btrim((SELECT auth.subject())), ''), NULLIF(btrim(spellsource.get_user_id()), '')) IS NOT NULL
    AND NOT spellsource.is_guest_subject(
      COALESCE(NULLIF(btrim((SELECT auth.subject())), ''), NULLIF(btrim(spellsource.get_user_id()), ''))
    )
    AND starts_with(
      id,
      COALESCE(NULLIF(btrim((SELECT auth.subject())), ''), NULLIF(btrim(spellsource.get_user_id()), ''))
    )
  );

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'cards',
    'decks',
    'deck_shares',
    'cards_in_deck',
    'published_cards',
    'generated_art',
    'rogue_run',
    'rogue_choice',
    'rogue_boss_encounter',
    'rogue_treasure_submissions',
    'friend_codes',
    'social_invites',
    'direct_messages',
    'draft_sessions',
    'content_clock',
    'published_card_history',
    'layered_art_revisions',
    'author_palettes',
    'workshop_constructed_matches'
  ]
  LOOP
    IF to_regclass('spellsource.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE spellsource.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('ALTER TABLE spellsource.%I FORCE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
END
$$;

-- Re-assert explicit @omit on layered_art_revisions (preserved by updated R__Postgraphile_Omit.sql).
COMMENT ON TABLE spellsource.layered_art_revisions IS E'@omit\nPrivate binary Aseprite history accessed only through save_layered_art and read_layered_art.';

-- Tighten keycloak.user_attribute grants (no TRUNCATE/TRIGGER/REFERENCES).
REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE keycloak.user_attribute FROM website;

-- 3. Composite `(thread_id, project_id)` and `(snapshot_id, project_id)` referential integrity
--    so a caller cannot bind a victim's `thread_id` or `snapshot_id` to their own `project_id`.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'spellsource.authoring_chat_threads'::regclass
      AND conname = 'uq_authoring_chat_threads_id_project'
  ) THEN
    ALTER TABLE spellsource.authoring_chat_threads
      ADD CONSTRAINT uq_authoring_chat_threads_id_project UNIQUE (id, project_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'spellsource.authoring_game_snapshots'::regclass
      AND conname = 'uq_authoring_game_snapshots_id_project'
  ) THEN
    ALTER TABLE spellsource.authoring_game_snapshots
      ADD CONSTRAINT uq_authoring_game_snapshots_id_project UNIQUE (id, project_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'spellsource.authoring_thread_members'::regclass
      AND conname = 'fk_authoring_thread_members_thread_project'
  ) THEN
    ALTER TABLE spellsource.authoring_thread_members
      ADD CONSTRAINT fk_authoring_thread_members_thread_project
      FOREIGN KEY (thread_id, project_id)
      REFERENCES spellsource.authoring_chat_threads (id, project_id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'spellsource.authoring_chat_messages'::regclass
      AND conname = 'fk_authoring_chat_messages_thread_project'
  ) THEN
    ALTER TABLE spellsource.authoring_chat_messages
      ADD CONSTRAINT fk_authoring_chat_messages_thread_project
      FOREIGN KEY (thread_id, project_id)
      REFERENCES spellsource.authoring_chat_threads (id, project_id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'spellsource.authoring_stream_events'::regclass
      AND conname = 'fk_authoring_stream_events_thread_project'
  ) THEN
    ALTER TABLE spellsource.authoring_stream_events
      ADD CONSTRAINT fk_authoring_stream_events_thread_project
      FOREIGN KEY (thread_id, project_id)
      REFERENCES spellsource.authoring_chat_threads (id, project_id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'spellsource.authoring_share_links'::regclass
      AND conname = 'fk_authoring_share_links_thread_project'
  ) THEN
    ALTER TABLE spellsource.authoring_share_links
      ADD CONSTRAINT fk_authoring_share_links_thread_project
      FOREIGN KEY (thread_id, project_id)
      REFERENCES spellsource.authoring_chat_threads (id, project_id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'spellsource.authoring_share_links'::regclass
      AND conname = 'fk_authoring_share_links_snapshot_project'
  ) THEN
    ALTER TABLE spellsource.authoring_share_links
      ADD CONSTRAINT fk_authoring_share_links_snapshot_project
      FOREIGN KEY (snapshot_id, project_id)
      REFERENCES spellsource.authoring_game_snapshots (id, project_id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'spellsource.authoring_share_links'::regclass
      AND conname = 'authoring_share_links_match_role_isolation_check'
  ) THEN
    ALTER TABLE spellsource.authoring_share_links
      ADD CONSTRAINT authoring_share_links_match_role_isolation_check
      CHECK (
        (scope IN ('MATCH_OPPONENT', 'MATCH_CHOICE') AND role IN ('OPPONENT', 'SPECTATOR') AND thread_id IS NULL)
        OR (scope NOT IN ('MATCH_OPPONENT', 'MATCH_CHOICE') AND role IN ('VIEWER', 'EDITOR'))
      );
  END IF;
END
$$;

-- 4. Fix `spellsource.authoring_share_links` RLS so non-owners cannot forge share links onto a victim's project/thread.
DROP POLICY IF EXISTS authoring_share_links_owner_all ON spellsource.authoring_share_links;
CREATE POLICY authoring_share_links_owner_all ON spellsource.authoring_share_links
  FOR ALL
  USING (
    created_by_sub = (SELECT auth.subject())
    AND NOT spellsource.is_guest_subject((SELECT auth.subject()))
  )
  WITH CHECK (
    created_by_sub = (SELECT auth.subject())
    AND NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      (
        scope IN ('THREAD', 'PROJECT', 'ARTIFACT')
        AND project_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM spellsource.authoring_projects p
          WHERE p.id = authoring_share_links.project_id
            AND p.owner_sub = (SELECT auth.subject())
        )
      )
      OR (
        scope = 'SNAPSHOT'
        AND project_id IS NOT NULL
        AND snapshot_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM spellsource.authoring_game_snapshots s
          WHERE s.id = authoring_share_links.snapshot_id
            AND s.project_id = authoring_share_links.project_id
            AND (
              s.created_by_sub = (SELECT auth.subject())
              OR EXISTS (
                SELECT 1 FROM spellsource.authoring_projects p
                WHERE p.id = s.project_id
                  AND p.owner_sub = (SELECT auth.subject())
              )
            )
        )
      )
      OR (
        scope IN ('MATCH_OPPONENT', 'MATCH_CHOICE')
        AND role IN ('OPPONENT', 'SPECTATOR')
        AND thread_id IS NULL
        AND (
          project_id IS NULL
          OR EXISTS (
            SELECT 1 FROM spellsource.authoring_projects p
            WHERE p.id = authoring_share_links.project_id
          )
        )
      )
    )
  );

-- 5. Column-guard trigger on `spellsource.authoring_projects` preventing project or single-thread EDITORs
--    from stealing `owner_sub` (via ON UPDATE CASCADE) or mutating owner-only sharing/archive fields.
CREATE OR REPLACE FUNCTION spellsource.enforce_authoring_project_owner_columns()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller text := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
BEGIN
  IF NEW.owner_sub IS DISTINCT FROM OLD.owner_sub THEN
    RAISE EXCEPTION 'FORBIDDEN: Project owner_sub is immutable.'
      USING ERRCODE = '42501';
  END IF;

  IF current_user IN ('website', 'spellsource_authoring_app')
     AND (v_caller IS NULL OR v_caller <> OLD.owner_sub) THEN
    IF NEW.is_shared IS DISTINCT FROM OLD.is_shared
       OR NEW.shared_card_key IS DISTINCT FROM OLD.shared_card_key
       OR NEW.is_archived IS DISTINCT FROM OLD.is_archived
       OR NEW.slug IS DISTINCT FROM OLD.slug
       OR NEW.scope IS DISTINCT FROM OLD.scope THEN
      RAISE EXCEPTION 'FORBIDDEN: Only the project owner may modify sharing, archive, slug, or scope settings.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_enforce_authoring_project_owner_columns ON spellsource.authoring_projects;
CREATE TRIGGER trg_enforce_authoring_project_owner_columns
  BEFORE UPDATE ON spellsource.authoring_projects
  FOR EACH ROW
  EXECUTE FUNCTION spellsource.enforce_authoring_project_owner_columns();

-- 6. Prevent tampering with historical immutable revision contents (`cards_map`, `author_sub`, `parent_revision_id`)
--    by restricting application `UPDATE` privileges on `authoring_revisions` strictly to validation report fields,
--    and prevent authorship spoofing on `authoring_chat_messages`.
REVOKE UPDATE ON spellsource.authoring_revisions FROM website, spellsource_authoring_app;
GRANT UPDATE (validation_status, validation_report) ON spellsource.authoring_revisions TO website, spellsource_authoring_app;

CREATE OR REPLACE FUNCTION spellsource.enforce_authoring_message_authorship()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller text := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
  v_project_owner text;
BEGIN
  IF current_user NOT IN ('website', 'spellsource_authoring_app') THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.author_sub IS NOT NULL AND v_caller IS NOT NULL AND NEW.author_sub <> v_caller THEN
      RAISE EXCEPTION 'FORBIDDEN: Cannot spoof author_sub on authoring_chat_messages.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  SELECT p.owner_sub INTO v_project_owner
  FROM spellsource.authoring_projects p
  WHERE p.id = OLD.project_id;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.author_sub IS DISTINCT FROM OLD.author_sub
       OR NEW.project_id IS DISTINCT FROM OLD.project_id
       OR NEW.thread_id IS DISTINCT FROM OLD.thread_id THEN
      RAISE EXCEPTION 'FORBIDDEN: Message authorship and thread binding are immutable.'
        USING ERRCODE = '42501';
    END IF;
    IF v_caller IS DISTINCT FROM OLD.author_sub AND v_caller IS DISTINCT FROM v_project_owner THEN
      RAISE EXCEPTION 'FORBIDDEN: Only the message author or project owner may update a message.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF v_caller IS DISTINCT FROM OLD.author_sub AND v_caller IS DISTINCT FROM v_project_owner THEN
      RAISE EXCEPTION 'FORBIDDEN: Only the message author or project owner may delete a message.'
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_enforce_authoring_message_authorship ON spellsource.authoring_chat_messages;
CREATE TRIGGER trg_enforce_authoring_message_authorship
  BEFORE INSERT OR UPDATE OR DELETE ON spellsource.authoring_chat_messages
  FOR EACH ROW
  EXECUTE FUNCTION spellsource.enforce_authoring_message_authorship();

-- 7. Harden `redeem_authoring_invite_row`:
--    - Include `project_owner_sub` & `invited_by_sub` on `PROJECT`-scope redemption.
--    - Never overwrite an existing `EDITOR` membership's `via_invite_id` when re-redeeming a `VIEWER` invite
--      (so revoking the `EDITOR` invite always revokes `EDITOR` access).
CREATE OR REPLACE FUNCTION spellsource.redeem_authoring_invite_row(p_invite_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, spellsource, keycloak, auth
AS $$
DECLARE
  v_caller text := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
  v_is_guest boolean;
  v_link spellsource.authoring_share_links;
  v_proj spellsource.authoring_projects;
  v_effective_role text;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Keycloak JWT required to redeem an invite.'
      USING ERRCODE = '42501';
  END IF;

  v_is_guest := spellsource.is_guest_subject(v_caller);

  SELECT l.* INTO v_link
    FROM spellsource.authoring_share_links l
   WHERE l.id = p_invite_id
     AND l.revoked_at IS NULL
     AND (l.expires_at IS NULL OR l.expires_at > clock_timestamp())
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Share invite is invalid or has been revoked.'
      USING ERRCODE = 'P0002';
  END IF;

  IF (v_link.requires_auth OR v_link.role = 'EDITOR') AND v_is_guest THEN
    RAISE EXCEPTION 'FORBIDDEN: Sign in with a full Spellsource account to redeem this invite.'
      USING ERRCODE = '42501';
  END IF;

  IF v_link.project_id IS NOT NULL THEN
    SELECT p.* INTO v_proj
      FROM spellsource.authoring_projects p
     WHERE p.id = v_link.project_id
       AND p.is_archived = false;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Shared project is unavailable.'
        USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF v_link.project_id IS NOT NULL AND v_caller = v_proj.owner_sub THEN
    v_effective_role := 'OWNER';
  ELSE
    v_effective_role := CASE
      WHEN v_link.role = 'EDITOR' AND NOT v_is_guest THEN 'EDITOR'
      ELSE 'VIEWER'
    END;

    IF v_link.scope = 'THREAD' AND v_link.thread_id IS NOT NULL THEN
      INSERT INTO spellsource.authoring_thread_members (
        thread_id, project_id, user_sub, project_owner_sub, role, invited_by_sub, via_invite_id
      )
      VALUES (
        v_link.thread_id, v_link.project_id, v_caller, v_proj.owner_sub, v_effective_role, v_link.created_by_sub, v_link.id
      )
      ON CONFLICT (thread_id, user_sub) DO UPDATE
        SET role = CASE
              WHEN spellsource.authoring_thread_members.role = 'EDITOR' OR EXCLUDED.role = 'EDITOR' THEN 'EDITOR'
              ELSE 'VIEWER'
            END,
            via_invite_id = CASE
              WHEN spellsource.authoring_thread_members.via_invite_id IS NULL THEN NULL
              WHEN spellsource.authoring_thread_members.role = 'EDITOR' AND EXCLUDED.role <> 'EDITOR'
                THEN spellsource.authoring_thread_members.via_invite_id
              ELSE EXCLUDED.via_invite_id
            END;
    ELSIF v_link.scope = 'PROJECT' AND v_link.project_id IS NOT NULL THEN
      INSERT INTO spellsource.authoring_project_members (
        project_id, project_owner_sub, user_sub, role, invited_by_sub, via_invite_id
      )
      VALUES (
        v_link.project_id, v_proj.owner_sub, v_caller, v_effective_role, v_link.created_by_sub, v_link.id
      )
      ON CONFLICT (project_id, user_sub) DO UPDATE
        SET role = CASE
              WHEN spellsource.authoring_project_members.role IN ('OWNER', 'EDITOR') THEN spellsource.authoring_project_members.role
              WHEN EXCLUDED.role = 'EDITOR' THEN 'EDITOR'
              ELSE 'VIEWER'
            END,
            via_invite_id = CASE
              WHEN spellsource.authoring_project_members.via_invite_id IS NULL THEN NULL
              WHEN spellsource.authoring_project_members.role IN ('OWNER', 'EDITOR') AND EXCLUDED.role <> 'EDITOR'
                THEN spellsource.authoring_project_members.via_invite_id
              ELSE EXCLUDED.via_invite_id
            END;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'role', v_effective_role,
    'isGuest', v_is_guest,
    'invite', spellsource.get_authoring_invite_landing(v_link.id)
  );
END
$$;
REVOKE ALL ON FUNCTION spellsource.redeem_authoring_invite_row(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.redeem_authoring_invite_row(uuid) TO website, spellsource_authoring_app;

-- 8. Harden `get_shared_authoring_card` and `fork_shared_authoring_project`:
--    - Do NOT grant unredeemed access for `requires_auth = true` links just because the caller is signed in.
--    - Scope `cards_map` to the single previewed card when accessed without project/thread membership.
--    - Explicitly block guest subjects from forking projects.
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
  v_is_guest boolean := spellsource.is_guest_subject(v_caller_sub);
  v_proj spellsource.authoring_projects;
  v_rev spellsource.authoring_revisions;
  v_is_owner boolean := false;
  v_member_role text := NULL;
  v_has_public_invite boolean := false;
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

  -- Unredeemed preview fallback applies ONLY to public (`requires_auth = false`) links (e.g. OpenGraph card renders).
  -- Private (`requires_auth = true`) invites require redeeming the invite UUID so `v_member_role` is populated.
  SELECT EXISTS (
    SELECT 1
      FROM spellsource.authoring_share_links l
     WHERE l.project_id = v_proj.id
       AND l.revoked_at IS NULL
       AND (l.expires_at IS NULL OR l.expires_at > clock_timestamp())
       AND l.requires_auth = false
       AND (
         l.scope IN ('THREAD', 'PROJECT')
         OR (
           l.scope = 'ARTIFACT'
           AND p_card_key IS NOT NULL
           AND btrim(p_card_key) <> ''
           AND l.artifact_key = btrim(p_card_key)
         )
       )
  ) INTO v_has_public_invite;

  v_can_edit := NOT v_is_guest AND (v_is_owner OR (v_member_role IN ('OWNER', 'EDITOR')));
  v_can_view := v_proj.is_shared OR v_is_owner OR (v_member_role IS NOT NULL) OR v_has_public_invite;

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
  IF v_is_owner OR v_member_role IS NOT NULL OR v_proj.is_shared THEN
    v_result.cards_map := v_rev.cards_map;
  ELSE
    v_result.cards_map := jsonb_build_object(v_resolved_key, v_entry);
  END IF;
  v_result.is_shared := (v_proj.is_shared OR v_has_public_invite OR v_member_role IS NOT NULL);
  v_result.can_edit_project := v_can_edit;
  v_result.viewer_authenticated := (v_caller_sub IS NOT NULL AND NOT v_is_guest);
  RETURN v_result;
END
$$;

-- 9. Harden `lookup_authoring_collaborator` (require non-guest auth, exclude guest accounts & disabled users),
--    `delete_or_rewind_authoring_messages` (require active OWNER/EDITOR membership & non-guest auth),
--    and `end_rogue_run` (remove `OR get_user_id() IS NULL` and unsafe `pg_temp` search_path).
CREATE OR REPLACE FUNCTION spellsource.lookup_authoring_collaborator(p_query text)
RETURNS TABLE (user_sub varchar(36), username text, display_name text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, spellsource, keycloak, auth
AS $$
DECLARE
  v_caller text := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
  v_q text := btrim(COALESCE(p_query, ''));
BEGIN
  IF v_caller IS NULL OR spellsource.is_guest_subject(v_caller) THEN
    RAISE EXCEPTION 'FORBIDDEN: Sign in with a full Spellsource account to look up collaborators.'
      USING ERRCODE = '42501';
  END IF;
  IF v_q = '' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT u.id::varchar(36) AS user_sub,
         COALESCE(u.username, '')::text AS username,
         COALESCE(NULLIF(btrim(u.username), ''), 'Designer')::text AS display_name
    FROM keycloak.user_entity u
   WHERE NOT spellsource.is_guest_subject(u.id)
     AND (
       lower(u.username) = lower(v_q)
       OR lower(u.email) = lower(v_q)
       OR u.id = v_q
     )
   LIMIT 1;
END
$$;
REVOKE ALL ON FUNCTION spellsource.lookup_authoring_collaborator(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.lookup_authoring_collaborator(text) TO website, spellsource_authoring_app;

CREATE OR REPLACE FUNCTION spellsource.delete_or_rewind_authoring_messages(
  p_thread_id uuid,
  p_message_id uuid,
  p_rewind boolean DEFAULT false
)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, spellsource, auth
AS $$
DECLARE
  v_caller varchar(36) := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
  v_target spellsource.authoring_chat_messages;
  v_owner varchar(36);
  v_is_active_editor boolean := false;
  v_deleted uuid[];
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Sign in required.';
  END IF;
  IF spellsource.is_guest_subject(v_caller) THEN
    RAISE EXCEPTION 'FORBIDDEN: Guest viewers cannot delete or rewind messages.';
  END IF;

  SELECT * INTO v_target
  FROM spellsource.authoring_chat_messages
  WHERE id = p_message_id AND thread_id = p_thread_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Message not found in thread.';
  END IF;

  SELECT owner_sub INTO v_owner
  FROM spellsource.authoring_projects
  WHERE id = v_target.project_id;

  IF v_caller <> v_owner THEN
    SELECT EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members pm
      WHERE pm.project_id = v_target.project_id
        AND pm.user_sub = v_caller
        AND pm.role IN ('OWNER', 'EDITOR')
    ) OR EXISTS (
      SELECT 1 FROM spellsource.authoring_thread_members tm
      WHERE tm.thread_id = p_thread_id
        AND tm.project_id = v_target.project_id
        AND tm.user_sub = v_caller
        AND tm.role = 'EDITOR'
    ) INTO v_is_active_editor;

    IF NOT v_is_active_editor OR p_rewind OR v_caller <> v_target.author_sub THEN
      RAISE EXCEPTION 'FORBIDDEN: Only the conversation owner or an active editor who authored this message can delete it.';
    END IF;
  END IF;

  IF p_rewind THEN
    WITH removed AS (
      DELETE FROM spellsource.authoring_chat_messages
      WHERE thread_id = p_thread_id
        AND (created_at > v_target.created_at
             OR (created_at = v_target.created_at AND id >= v_target.id))
      RETURNING id
    )
    SELECT COALESCE(array_agg(id), '{}'::uuid[]) INTO v_deleted FROM removed;
  ELSE
    WITH removed AS (
      DELETE FROM spellsource.authoring_chat_messages
      WHERE id = p_message_id AND thread_id = p_thread_id
      RETURNING id
    )
    SELECT COALESCE(array_agg(id), '{}'::uuid[]) INTO v_deleted FROM removed;
  END IF;

  RETURN v_deleted;
END
$$;
REVOKE ALL ON FUNCTION spellsource.delete_or_rewind_authoring_messages(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.delete_or_rewind_authoring_messages(uuid, uuid, boolean) TO website, spellsource_authoring_app;

CREATE OR REPLACE FUNCTION spellsource.end_rogue_run(rogue_id bigint)
RETURNS spellsource.rogue_run
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, spellsource, auth
AS $$
DECLARE
  v_caller text := COALESCE(NULLIF(btrim((SELECT auth.subject())), ''), NULLIF(btrim(spellsource.get_user_id()), ''));
  v_rogue_run spellsource.rogue_run%rowtype;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Sign in required to end a rogue run.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE spellsource.rogue_run
     SET ended_at = now(),
         state    = 'FINISHED'
   WHERE id = rogue_id
     AND player = v_caller
  RETURNING * INTO v_rogue_run;

  RETURN v_rogue_run;
END
$$;
REVOKE ALL ON FUNCTION spellsource.end_rogue_run(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.end_rogue_run(bigint) TO website, spellsource_authoring_app;

-- 10. Explicitly block guest subjects in `fork_shared_authoring_project`.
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
  v_caller_sub text := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
  v_preview spellsource.shared_authoring_card_preview;
  v_fork_title text;
  v_slug text;
  v_new_proj spellsource.authoring_projects;
  v_new_rev_id uuid := gen_random_uuid();
BEGIN
  IF v_caller_sub IS NULL OR spellsource.is_guest_subject(v_caller_sub) THEN
    RAISE EXCEPTION 'FORBIDDEN: Sign in with a full Spellsource account to fork a shared card.'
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
REVOKE ALL ON FUNCTION spellsource.fork_shared_authoring_project(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.fork_shared_authoring_project(uuid, text, text) TO website, spellsource_authoring_app, admin;
