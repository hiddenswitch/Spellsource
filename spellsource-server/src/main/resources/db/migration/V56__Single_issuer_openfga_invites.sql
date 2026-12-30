-- V56: Single-issuer Keycloak + OpenFGA `invite:<uuid>` sharing & snapshot playtest consolidation.
--
-- 1. Eliminates ad-hoc bearer/capability tokens in PostgreSQL:
--    - Drops `spellsource.authoring_share_links.token` (URLs carry resource UUID `id` = `invite:<id>`).
--    - Migrates `spellsource.snapshot_play_links` into `spellsource.authoring_share_links` (`scope = 'SNAPSHOT'`)
--      and drops `spellsource.snapshot_play_links`.
--    - Drops anonymous `SECURITY DEFINER` project/message bundle bypasses (`get_shared_authoring_bundle`,
--      `resolve_authoring_share_link`, `claim_authoring_share_link_membership`).
-- 2. Enforces Zero-Trust Guest vs User Isolation under FORCE ROW LEVEL SECURITY:
--    - Every viewer (signed-in user or Keycloak `Guest_*` account) authenticates with a real Keycloak RS256 JWT.
--    - `spellsource.is_guest_subject(sub)` statically blocks guest accounts from holding `EDITOR` / `OWNER`
--      memberships or writing threads, messages, or revisions.
--    - `via_invite_id` tracks link-redeemed memberships; revoking an invite automatically purges only
--      `via_invite_id` rows while keeping directly invited collaborators (`via_invite_id IS NULL`) intact.

-- 1. Identify Keycloak guest accounts (`spellsource.guests` or `Guest_*` username in `keycloak.user_entity`).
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
        AND u.username ILIKE 'guest_%'
    )
  );
$$;
REVOKE ALL ON FUNCTION spellsource.is_guest_subject(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.is_guest_subject(text) TO website, spellsource_authoring_app;

-- 2. Expand `spellsource.authoring_share_links` to unify conversation, artifact, project, snapshot,
--    and match-opponent OpenFGA `invite:<id>` records, and drop the ad-hoc `token` column.
ALTER TABLE spellsource.authoring_share_links
  ADD COLUMN IF NOT EXISTS snapshot_id uuid REFERENCES spellsource.authoring_game_snapshots(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS match_session_id text,
  ADD COLUMN IF NOT EXISTS lobby_id text;

ALTER TABLE spellsource.authoring_share_links
  ALTER COLUMN project_id DROP NOT NULL;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'spellsource.authoring_share_links'::regclass
      AND c.contype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE spellsource.authoring_share_links DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END
$$;

-- Migrate existing V43 snapshot_play_links rows preserving `l.token` UUID as the `invite:<id>` primary key.
DO $$
BEGIN
  IF to_regclass('spellsource.snapshot_play_links') IS NOT NULL THEN
    INSERT INTO spellsource.authoring_share_links (
      id, token, scope, project_id, snapshot_id, title, role, requires_auth, created_by_sub, created_at
    )
    SELECT
      l.token,
      l.token::text,
      'SNAPSHOT',
      s.project_id,
      l.snapshot_id,
      COALESCE(NULLIF(btrim(s.label), ''), 'Shared Playtest'),
      'VIEWER',
      false,
      s.created_by_sub,
      COALESCE(s.created_at, clock_timestamp())
    FROM spellsource.snapshot_play_links l
    JOIN spellsource.authoring_game_snapshots s ON s.id = l.snapshot_id
    ON CONFLICT (id) DO NOTHING;

    DROP TABLE spellsource.snapshot_play_links;
  END IF;
END
$$;

DROP FUNCTION IF EXISTS spellsource.get_shared_authoring_bundle(text, uuid);
DROP FUNCTION IF EXISTS spellsource.resolve_authoring_share_link(text);
DROP FUNCTION IF EXISTS spellsource.claim_authoring_share_link_membership(text);

ALTER TABLE spellsource.authoring_share_links
  DROP COLUMN IF EXISTS token;

ALTER TABLE spellsource.authoring_share_links
  ADD CONSTRAINT authoring_share_links_scope_check
    CHECK (scope IN ('THREAD', 'ARTIFACT', 'PROJECT', 'SNAPSHOT', 'MATCH_OPPONENT', 'MATCH_CHOICE')),
  ADD CONSTRAINT authoring_share_links_role_check
    CHECK (role IN ('VIEWER', 'EDITOR', 'OPPONENT', 'SPECTATOR')),
  ADD CONSTRAINT authoring_share_links_artifact_kind_check
    CHECK (artifact_kind IS NULL OR artifact_kind IN ('CARD', 'SPRITE', 'VFX', 'DECK', 'SNAPSHOT', 'GENERIC')),
  ADD CONSTRAINT authoring_share_links_thread_required_check
    CHECK (scope <> 'THREAD' OR (project_id IS NOT NULL AND thread_id IS NOT NULL)),
  ADD CONSTRAINT authoring_share_links_project_required_check
    CHECK (scope NOT IN ('PROJECT', 'ARTIFACT', 'SNAPSHOT') OR project_id IS NOT NULL),
  ADD CONSTRAINT authoring_share_links_artifact_required_check
    CHECK (scope <> 'ARTIFACT' OR (artifact_key IS NOT NULL AND length(btrim(artifact_key)) > 0)),
  ADD CONSTRAINT authoring_share_links_snapshot_required_check
    CHECK (scope <> 'SNAPSHOT' OR snapshot_id IS NOT NULL),
  ADD CONSTRAINT authoring_share_links_editor_auth_check
    CHECK (role <> 'EDITOR' OR requires_auth = true);

CREATE INDEX IF NOT EXISTS idx_authoring_share_links_snapshot
  ON spellsource.authoring_share_links(snapshot_id, created_at DESC)
  WHERE scope = 'SNAPSHOT' AND revoked_at IS NULL;

-- 3. Track `via_invite_id` on thread and project memberships so revoking an invite link immediately
--    revokes entrants who joined via that link while preserving directly invited collaborators.
ALTER TABLE spellsource.authoring_thread_members
  ADD COLUMN IF NOT EXISTS via_invite_id uuid REFERENCES spellsource.authoring_share_links(id) ON DELETE CASCADE;

ALTER TABLE spellsource.authoring_project_members
  ADD COLUMN IF NOT EXISTS via_invite_id uuid REFERENCES spellsource.authoring_share_links(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_authoring_thread_members_invite
  ON spellsource.authoring_thread_members(via_invite_id)
  WHERE via_invite_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_authoring_project_members_invite
  ON spellsource.authoring_project_members(via_invite_id)
  WHERE via_invite_id IS NOT NULL;

CREATE OR REPLACE FUNCTION spellsource.cascade_revoked_authoring_invite()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, spellsource
AS $$
BEGIN
  IF NEW.revoked_at IS NOT NULL AND (OLD.revoked_at IS NULL OR NEW.revoked_at <> OLD.revoked_at) THEN
    DELETE FROM spellsource.authoring_thread_members WHERE via_invite_id = NEW.id;
    DELETE FROM spellsource.authoring_project_members WHERE via_invite_id = NEW.id;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_cascade_revoked_authoring_invite ON spellsource.authoring_share_links;
CREATE TRIGGER trg_cascade_revoked_authoring_invite
  AFTER UPDATE OF revoked_at ON spellsource.authoring_share_links
  FOR EACH ROW
  EXECUTE FUNCTION spellsource.cascade_revoked_authoring_invite();

-- 4. Defense-in-depth trigger & RLS preventing Keycloak guest accounts from ever holding EDITOR/OWNER
--    memberships or executing write mutations.
CREATE OR REPLACE FUNCTION spellsource.enforce_no_guest_editor_membership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, spellsource
AS $$
BEGIN
  IF NEW.role IN ('OWNER', 'EDITOR') AND spellsource.is_guest_subject(NEW.user_sub) THEN
    RAISE EXCEPTION 'FORBIDDEN: Guest accounts cannot hold % access.', NEW.role
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_no_guest_thread_editor ON spellsource.authoring_thread_members;
CREATE TRIGGER trg_no_guest_thread_editor
  BEFORE INSERT OR UPDATE ON spellsource.authoring_thread_members
  FOR EACH ROW
  EXECUTE FUNCTION spellsource.enforce_no_guest_editor_membership();

DROP TRIGGER IF EXISTS trg_no_guest_project_editor ON spellsource.authoring_project_members;
CREATE TRIGGER trg_no_guest_project_editor
  BEFORE INSERT OR UPDATE ON spellsource.authoring_project_members
  FOR EACH ROW
  EXECUTE FUNCTION spellsource.enforce_no_guest_editor_membership();

DROP POLICY IF EXISTS authoring_chat_threads_write ON spellsource.authoring_chat_threads;
CREATE POLICY authoring_chat_threads_write ON spellsource.authoring_chat_threads
  FOR ALL
  USING (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_chat_threads.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.thread_id = authoring_chat_threads.id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  )
  WITH CHECK (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_chat_threads.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.thread_id = authoring_chat_threads.id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  );

DROP POLICY IF EXISTS authoring_chat_messages_write ON spellsource.authoring_chat_messages;
CREATE POLICY authoring_chat_messages_write ON spellsource.authoring_chat_messages
  FOR ALL
  USING (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_chat_messages.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.thread_id = authoring_chat_messages.thread_id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  )
  WITH CHECK (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_chat_messages.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.thread_id = authoring_chat_messages.thread_id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  );

DROP POLICY IF EXISTS authoring_revisions_insert ON spellsource.authoring_revisions;
CREATE POLICY authoring_revisions_insert ON spellsource.authoring_revisions
  FOR INSERT
  WITH CHECK (
    author_sub = (SELECT auth.subject())
    AND NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_revisions.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.project_id = authoring_revisions.project_id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  );

-- 5. Metadata-only invite landing lookup for `/share/<inviteId>` OpenGraph SSR unfurling.
--    Never returns chat messages, revisions, or private cards_map payloads.
CREATE OR REPLACE FUNCTION spellsource.get_authoring_invite_landing(p_invite_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, spellsource, keycloak
AS $$
DECLARE
  v_link spellsource.authoring_share_links;
  v_proj spellsource.authoring_projects;
  v_thread spellsource.authoring_chat_threads;
  v_has_proj boolean := false;
  v_has_thread boolean := false;
  v_participants jsonb := '[]'::jsonb;
BEGIN
  IF p_invite_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT l.* INTO v_link
    FROM spellsource.authoring_share_links l
   WHERE l.id = p_invite_id
     AND l.revoked_at IS NULL
     AND (l.expires_at IS NULL OR l.expires_at > clock_timestamp())
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_link.project_id IS NOT NULL THEN
    SELECT p.* INTO v_proj
      FROM spellsource.authoring_projects p
     WHERE p.id = v_link.project_id
       AND p.is_archived = false;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    v_has_proj := true;
  END IF;

  IF v_link.thread_id IS NOT NULL THEN
    SELECT t.* INTO v_thread
      FROM spellsource.authoring_chat_threads t
     WHERE t.id = v_link.thread_id
       AND (NOT v_has_proj OR t.project_id = v_proj.id);
    v_has_thread := FOUND;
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
        SELECT COALESCE(CASE WHEN v_has_proj THEN v_proj.owner_sub END, v_link.created_by_sub)::text AS user_sub,
               'OWNER'::text AS role,
               3 AS role_rank
        UNION ALL
        SELECT tm.user_sub::text AS user_sub,
               tm.role::text AS role,
               CASE WHEN tm.role = 'EDITOR' THEN 2 ELSE 1 END AS role_rank
          FROM spellsource.authoring_thread_members tm
         WHERE v_has_thread
           AND tm.thread_id = v_thread.id
           AND tm.user_sub <> COALESCE(CASE WHEN v_has_proj THEN v_proj.owner_sub END, v_link.created_by_sub)
           AND NOT spellsource.is_guest_subject(tm.user_sub)
      ) p
      LEFT JOIN keycloak.user_entity u ON u.id = p.user_sub
      ORDER BY p.user_sub, p.role_rank DESC
    ) dedup;

  RETURN jsonb_build_object(
    'id', v_link.id,
    'scope', v_link.scope,
    'projectId', v_link.project_id,
    'threadId', v_link.thread_id,
    'artifactKey', v_link.artifact_key,
    'artifactKind', v_link.artifact_kind,
    'snapshotId', v_link.snapshot_id,
    'matchSessionId', v_link.match_session_id,
    'lobbyId', v_link.lobby_id,
    'title', COALESCE(
      NULLIF(btrim(v_link.title), ''),
      CASE
        WHEN v_link.scope = 'ARTIFACT' AND v_link.artifact_key IS NOT NULL THEN v_link.artifact_key
        WHEN v_has_thread THEN v_thread.title
        WHEN v_has_proj THEN v_proj.title
        ELSE 'Shared Item'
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
    END,
    'participants', v_participants
  );
END
$$;
REVOKE ALL ON FUNCTION spellsource.get_authoring_invite_landing(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.get_authoring_invite_landing(uuid) TO website, spellsource_authoring_app;

-- 6. Authenticated invite redemption RPC (requires a real Keycloak User or Guest RS256 JWT).
--    Records `via_invite_id = p_invite_id` so subsequent standard FORCE RLS queries work directly
--    without any URL `shareToken` parameter, and revoking the invite immediately revokes access.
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
              ELSE EXCLUDED.via_invite_id
            END;
    ELSIF v_link.scope = 'PROJECT' AND v_link.project_id IS NOT NULL THEN
      INSERT INTO spellsource.authoring_project_members (
        project_id, user_sub, role, via_invite_id
      )
      VALUES (
        v_link.project_id, v_caller, v_effective_role, v_link.id
      )
      ON CONFLICT (project_id, user_sub) DO UPDATE
        SET role = CASE
              WHEN spellsource.authoring_project_members.role IN ('OWNER', 'EDITOR') THEN spellsource.authoring_project_members.role
              WHEN EXCLUDED.role = 'EDITOR' THEN 'EDITOR'
              ELSE 'VIEWER'
            END,
            via_invite_id = CASE
              WHEN spellsource.authoring_project_members.via_invite_id IS NULL THEN NULL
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

-- 7. Filter ephemeral `Guest_*` viewers out of thread header conversant avatars while keeping
--    full named owners, editors, and directly invited viewers visible.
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
          'role', p.role,
          'viaInviteId', p.via_invite_id
        ) AS row_json
      FROM (
        SELECT v_proj.owner_sub::text AS user_sub, 'OWNER'::text AS role, 3 AS role_rank, NULL::uuid AS via_invite_id
        UNION ALL
        SELECT tm.user_sub::text AS user_sub,
               tm.role::text AS role,
               CASE WHEN tm.role = 'EDITOR' THEN 2 ELSE 1 END AS role_rank,
               tm.via_invite_id
          FROM spellsource.authoring_thread_members tm
         WHERE tm.thread_id = v_thread.id
           AND tm.user_sub <> v_proj.owner_sub
           AND (tm.via_invite_id IS NULL OR NOT spellsource.is_guest_subject(tm.user_sub))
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

-- 9. Consolidate `spellsource.set_snapshot_play_link` onto `spellsource.authoring_share_links` (`scope = 'SNAPSHOT'`).
CREATE OR REPLACE FUNCTION spellsource.set_snapshot_play_link(snapshot uuid, enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, spellsource, auth
AS $$
DECLARE
  v_caller text := NULLIF(btrim(COALESCE((SELECT auth.subject()), '')), '');
  v_snap spellsource.authoring_game_snapshots;
  v_invite_id uuid;
BEGIN
  IF v_caller IS NULL OR spellsource.is_guest_subject(v_caller) THEN
    RAISE EXCEPTION 'Snapshot not found or permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT s.* INTO v_snap
    FROM spellsource.authoring_game_snapshots s
    JOIN spellsource.authoring_projects p ON p.id = s.project_id
   WHERE s.id = snapshot
     AND p.owner_sub = v_caller
     AND NOT p.is_archived;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Snapshot not found or permission denied' USING ERRCODE = '42501';
  END IF;

  IF enabled THEN
    SELECT l.id INTO v_invite_id
      FROM spellsource.authoring_share_links l
     WHERE l.scope = 'SNAPSHOT'
       AND l.snapshot_id = snapshot
       AND l.revoked_at IS NULL
     ORDER BY l.created_at DESC
     LIMIT 1;

    IF v_invite_id IS NULL THEN
      INSERT INTO spellsource.authoring_share_links (
        scope, project_id, snapshot_id, title, role, requires_auth, created_by_sub
      )
      VALUES (
        'SNAPSHOT',
        v_snap.project_id,
        snapshot,
        COALESCE(NULLIF(btrim(v_snap.label), ''), 'Shared Playtest'),
        'VIEWER',
        false,
        v_caller
      )
      RETURNING id INTO v_invite_id;
    END IF;
  ELSE
    UPDATE spellsource.authoring_share_links
       SET revoked_at = clock_timestamp()
     WHERE scope = 'SNAPSHOT'
       AND snapshot_id = snapshot
       AND revoked_at IS NULL;
  END IF;

  RETURN jsonb_build_object('inviteId', v_invite_id, 'token', v_invite_id);
END
$$;
REVOKE ALL ON FUNCTION spellsource.set_snapshot_play_link(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.set_snapshot_play_link(uuid, boolean) TO website, spellsource_authoring_app;

-- 10. Update `get_shared_authoring_card` to use `authoring_share_links` without `token` and enforce
--     non-guest auth when `requires_auth = true`.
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
  v_has_active_invite boolean := false;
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
       AND (NOT l.requires_auth OR (v_caller_sub IS NOT NULL AND NOT v_is_guest))
       AND (
         l.scope IN ('THREAD', 'PROJECT')
         OR (
           l.scope = 'ARTIFACT'
           AND (p_card_key IS NULL OR btrim(p_card_key) = '' OR l.artifact_key = btrim(p_card_key))
         )
       )
  ) INTO v_has_active_invite;

  v_can_edit := NOT v_is_guest AND (v_is_owner OR (v_member_role IN ('OWNER', 'EDITOR')));
  v_can_view := v_proj.is_shared OR v_is_owner OR (v_member_role IS NOT NULL) OR v_has_active_invite;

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
  v_result.is_shared := (v_proj.is_shared OR v_has_active_invite);
  v_result.can_edit_project := v_can_edit;
  v_result.viewer_authenticated := (v_caller_sub IS NOT NULL AND NOT v_is_guest);
  RETURN v_result;
END
$$;
