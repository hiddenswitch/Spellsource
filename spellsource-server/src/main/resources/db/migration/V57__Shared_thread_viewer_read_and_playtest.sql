-- V57: Complete thread-level collaborator & Keycloak guest viewer FORCE ROW LEVEL SECURITY policies:
-- 1. Allow redeemed thread-level viewers and collaborators (`spellsource.authoring_thread_members`,
--    including Keycloak guest viewers) to SELECT shared thread stream events, project art assets,
--    game snapshots, and their own live playtest sessions.
-- 2. Allow non-guest thread-level EDITOR collaborators (`tm.role = 'EDITOR'` and
--    `NOT spellsource.is_guest_subject(...)`) to write stream events, usage ledger records,
--    project head updates (`commit_project_patch`), revision updates, snapshots, and art assets.

DROP POLICY IF EXISTS authoring_projects_insert ON spellsource.authoring_projects;
CREATE POLICY authoring_projects_insert ON spellsource.authoring_projects
  FOR INSERT
  WITH CHECK (
    owner_sub = (SELECT auth.subject())
    AND NOT spellsource.is_guest_subject((SELECT auth.subject()))
  );

DROP POLICY IF EXISTS authoring_projects_update ON spellsource.authoring_projects;
CREATE POLICY authoring_projects_update ON spellsource.authoring_projects
  FOR UPDATE
  USING (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      owner_sub = (SELECT auth.subject())
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_projects.id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.project_id = authoring_projects.id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  )
  WITH CHECK (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      owner_sub = (SELECT auth.subject())
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_projects.id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.project_id = authoring_projects.id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  );

DROP POLICY IF EXISTS authoring_revisions_update ON spellsource.authoring_revisions;
CREATE POLICY authoring_revisions_update ON spellsource.authoring_revisions
  FOR UPDATE
  USING (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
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
  )
  WITH CHECK (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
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

DROP POLICY IF EXISTS authoring_game_snapshots_select ON spellsource.authoring_game_snapshots;
CREATE POLICY authoring_game_snapshots_select ON spellsource.authoring_game_snapshots
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_game_snapshots.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_thread_members tm
      WHERE tm.project_id = authoring_game_snapshots.project_id
        AND tm.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_game_snapshots_write ON spellsource.authoring_game_snapshots;
CREATE POLICY authoring_game_snapshots_write ON spellsource.authoring_game_snapshots
  FOR ALL
  USING (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_game_snapshots.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.project_id = authoring_game_snapshots.project_id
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
        WHERE m.project_id = authoring_game_snapshots.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.project_id = authoring_game_snapshots.project_id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  );

DROP POLICY IF EXISTS authoring_art_assets_select ON spellsource.authoring_art_assets;
CREATE POLICY authoring_art_assets_select ON spellsource.authoring_art_assets
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_art_assets.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_thread_members tm
      WHERE tm.project_id = authoring_art_assets.project_id
        AND tm.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_art_assets_write ON spellsource.authoring_art_assets;
CREATE POLICY authoring_art_assets_write ON spellsource.authoring_art_assets
  FOR ALL
  USING (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_art_assets.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.project_id = authoring_art_assets.project_id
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
        WHERE m.project_id = authoring_art_assets.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.project_id = authoring_art_assets.project_id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  );

DROP POLICY IF EXISTS authoring_live_sessions_select ON spellsource.authoring_live_sessions;
CREATE POLICY authoring_live_sessions_select ON spellsource.authoring_live_sessions
  FOR SELECT
  USING (
    owner_sub = (SELECT auth.subject())
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_live_sessions.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_stream_events_select ON spellsource.authoring_stream_events;
CREATE POLICY authoring_stream_events_select ON spellsource.authoring_stream_events
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_stream_events.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_thread_members tm
      WHERE tm.thread_id = authoring_stream_events.thread_id
        AND tm.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_stream_events_write ON spellsource.authoring_stream_events;
CREATE POLICY authoring_stream_events_write ON spellsource.authoring_stream_events
  FOR ALL
  USING (
    NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_stream_events.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.thread_id = authoring_stream_events.thread_id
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
        WHERE m.project_id = authoring_stream_events.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.thread_id = authoring_stream_events.thread_id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  );

DROP POLICY IF EXISTS authoring_usage_ledger_insert ON spellsource.authoring_usage_ledger;
CREATE POLICY authoring_usage_ledger_insert ON spellsource.authoring_usage_ledger
  FOR INSERT
  WITH CHECK (
    user_sub = (SELECT auth.subject())
    AND NOT spellsource.is_guest_subject((SELECT auth.subject()))
    AND (
      project_id IS NULL
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_usage_ledger.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_thread_members tm
        WHERE tm.project_id = authoring_usage_ledger.project_id
          AND tm.user_sub = (SELECT auth.subject())
          AND tm.role = 'EDITOR'
      )
    )
  );
