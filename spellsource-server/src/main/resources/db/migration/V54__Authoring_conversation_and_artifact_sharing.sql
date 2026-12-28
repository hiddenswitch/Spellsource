-- V54: Conversation & individual artifact sharing, multi-conversant thread membership,
-- revocable share links, collaborator profile lookup, and atomic message delete/rewind.

-- 1. Thread-level collaborators (denormalized project_owner_sub avoids recursive RLS joins)
CREATE TABLE IF NOT EXISTS spellsource.authoring_thread_members (
  thread_id uuid NOT NULL REFERENCES spellsource.authoring_chat_threads(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  user_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  project_owner_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('EDITOR', 'VIEWER')),
  invited_by_sub varchar(36) REFERENCES keycloak.user_entity(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (thread_id, user_sub),
  FOREIGN KEY (project_id, project_owner_sub)
    REFERENCES spellsource.authoring_projects (id, owner_sub)
    ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_authoring_thread_members_user
  ON spellsource.authoring_thread_members(user_sub, thread_id);
CREATE INDEX IF NOT EXISTS idx_authoring_thread_members_project
  ON spellsource.authoring_thread_members(project_id, user_sub);

-- 2. Revocable opaque share links (conversation, individual artifact, or project scope)
CREATE TABLE IF NOT EXISTS spellsource.authoring_share_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text NOT NULL UNIQUE CHECK (length(token) BETWEEN 16 AND 128),
  scope text NOT NULL CHECK (scope IN ('THREAD', 'ARTIFACT', 'PROJECT')),
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects(id) ON DELETE CASCADE,
  thread_id uuid REFERENCES spellsource.authoring_chat_threads(id) ON DELETE CASCADE,
  artifact_key text,
  artifact_kind text CHECK (artifact_kind IS NULL OR artifact_kind IN ('CARD', 'SPRITE', 'VFX', 'DECK', 'SNAPSHOT', 'GENERIC')),
  role text NOT NULL DEFAULT 'VIEWER' CHECK (role IN ('VIEWER', 'EDITOR')),
  requires_auth boolean NOT NULL DEFAULT false,
  created_by_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (scope <> 'THREAD' OR thread_id IS NOT NULL),
  CHECK (scope <> 'ARTIFACT' OR (artifact_key IS NOT NULL AND length(btrim(artifact_key)) > 0)),
  CHECK (role <> 'EDITOR' OR requires_auth = true)
);
CREATE INDEX IF NOT EXISTS idx_authoring_share_links_project
  ON spellsource.authoring_share_links(project_id, created_at DESC)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_authoring_share_links_thread
  ON spellsource.authoring_share_links(thread_id, created_at DESC)
  WHERE revoked_at IS NULL;

-- 3. FORCE ROW LEVEL SECURITY on new tables
ALTER TABLE spellsource.authoring_thread_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_thread_members FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS authoring_thread_members_select ON spellsource.authoring_thread_members;
CREATE POLICY authoring_thread_members_select ON spellsource.authoring_thread_members
  FOR SELECT
  USING (
    user_sub = (SELECT auth.subject())
    OR project_owner_sub = (SELECT auth.subject())
  );

DROP POLICY IF EXISTS authoring_thread_members_insert ON spellsource.authoring_thread_members;
CREATE POLICY authoring_thread_members_insert ON spellsource.authoring_thread_members
  FOR INSERT
  WITH CHECK (project_owner_sub = (SELECT auth.subject()));

DROP POLICY IF EXISTS authoring_thread_members_update ON spellsource.authoring_thread_members;
CREATE POLICY authoring_thread_members_update ON spellsource.authoring_thread_members
  FOR UPDATE
  USING (project_owner_sub = (SELECT auth.subject()))
  WITH CHECK (project_owner_sub = (SELECT auth.subject()));

DROP POLICY IF EXISTS authoring_thread_members_delete ON spellsource.authoring_thread_members;
CREATE POLICY authoring_thread_members_delete ON spellsource.authoring_thread_members
  FOR DELETE
  USING (
    project_owner_sub = (SELECT auth.subject())
    OR user_sub = (SELECT auth.subject())
  );

ALTER TABLE spellsource.authoring_share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_share_links FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS authoring_share_links_owner_all ON spellsource.authoring_share_links;
CREATE POLICY authoring_share_links_owner_all ON spellsource.authoring_share_links
  FOR ALL
  USING (created_by_sub = (SELECT auth.subject()))
  WITH CHECK (created_by_sub = (SELECT auth.subject()));

GRANT SELECT, INSERT, UPDATE, DELETE ON spellsource.authoring_thread_members, spellsource.authoring_share_links
  TO website, spellsource_authoring_app;

-- 4. Extend existing FORCE RLS policies so thread-level members can read/edit their shared thread
-- without gaining access to unrelated threads in the same project.
DROP POLICY IF EXISTS authoring_projects_select ON spellsource.authoring_projects;
CREATE POLICY authoring_projects_select ON spellsource.authoring_projects
  FOR SELECT
  USING (
    owner_sub = (SELECT auth.subject())
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_projects.id
        AND m.user_sub = (SELECT auth.subject())
    )
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_thread_members tm
      WHERE tm.project_id = authoring_projects.id
        AND tm.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_chat_threads_select ON spellsource.authoring_chat_threads;
CREATE POLICY authoring_chat_threads_select ON spellsource.authoring_chat_threads
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_chat_threads.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_thread_members tm
      WHERE tm.thread_id = authoring_chat_threads.id
        AND tm.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_chat_threads_write ON spellsource.authoring_chat_threads;
CREATE POLICY authoring_chat_threads_write ON spellsource.authoring_chat_threads
  FOR ALL
  USING (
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
  WITH CHECK (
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
  );

DROP POLICY IF EXISTS authoring_chat_messages_select ON spellsource.authoring_chat_messages;
CREATE POLICY authoring_chat_messages_select ON spellsource.authoring_chat_messages
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_chat_messages.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_thread_members tm
      WHERE tm.thread_id = authoring_chat_messages.thread_id
        AND tm.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_chat_messages_write ON spellsource.authoring_chat_messages;
CREATE POLICY authoring_chat_messages_write ON spellsource.authoring_chat_messages
  FOR ALL
  USING (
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
  WITH CHECK (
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
  );

DROP POLICY IF EXISTS authoring_revisions_select ON spellsource.authoring_revisions;
CREATE POLICY authoring_revisions_select ON spellsource.authoring_revisions
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_revisions.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_thread_members tm
      WHERE tm.project_id = authoring_revisions.project_id
        AND tm.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_revisions_insert ON spellsource.authoring_revisions;
CREATE POLICY authoring_revisions_insert ON spellsource.authoring_revisions
  FOR INSERT
  WITH CHECK (
    author_sub = (SELECT auth.subject())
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

-- 5. SECURITY DEFINER share-link token resolution (no broad table SELECT)
CREATE OR REPLACE FUNCTION spellsource.resolve_authoring_share_link(p_token text)
RETURNS TABLE (
  id uuid,
  scope text,
  project_id uuid,
  thread_id uuid,
  artifact_key text,
  artifact_kind text,
  role text,
  requires_auth boolean,
  created_by_sub varchar(36),
  expires_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, spellsource
AS $$
  SELECT l.id, l.scope, l.project_id, l.thread_id, l.artifact_key, l.artifact_kind,
         l.role, l.requires_auth, l.created_by_sub, l.expires_at
  FROM spellsource.authoring_share_links l
  WHERE l.token = p_token
    AND l.revoked_at IS NULL
    AND (l.expires_at IS NULL OR l.expires_at > clock_timestamp())
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION spellsource.resolve_authoring_share_link(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.resolve_authoring_share_link(text) TO website, spellsource_authoring_app;

-- 6. Collaborator display profile lookup (minimal non-PII fields for chat avatars & invites)
CREATE OR REPLACE FUNCTION spellsource.lookup_authoring_collaborator(p_query text)
RETURNS TABLE (user_sub varchar(36), username text, display_name text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, keycloak
AS $$
  SELECT u.id::varchar(36) AS user_sub,
         COALESCE(u.username, '')::text AS username,
         COALESCE(NULLIF(btrim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), ''), u.username, 'Designer')::text AS display_name
  FROM keycloak.user_entity u
  WHERE lower(u.username) = lower(btrim(p_query))
     OR lower(u.email) = lower(btrim(p_query))
     OR u.id = btrim(p_query)
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION spellsource.lookup_authoring_collaborator(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.lookup_authoring_collaborator(text) TO website, spellsource_authoring_app;

-- 7. Atomic delete / rewind RPC enforcing owner or own-message authorship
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
  v_caller varchar(36) := auth.subject();
  v_target spellsource.authoring_chat_messages;
  v_owner varchar(36);
  v_deleted uuid[];
BEGIN
  IF v_caller IS NULL OR v_caller = '' THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Sign in required.';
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

  IF v_caller <> v_owner AND (p_rewind OR v_caller <> v_target.author_sub) THEN
    RAISE EXCEPTION 'FORBIDDEN: Only the conversation owner can rewind or delete another conversant''s messages.';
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
