CREATE TABLE spellsource.snapshot_play_links (
  snapshot_id uuid PRIMARY KEY REFERENCES spellsource.authoring_game_snapshots ON DELETE CASCADE,
  token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid()
);
ALTER TABLE spellsource.snapshot_play_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.snapshot_play_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON spellsource.snapshot_play_links FROM PUBLIC, website, spellsource_authoring_app;
GRANT SELECT ON spellsource.snapshot_play_links TO admin;

CREATE FUNCTION spellsource.set_snapshot_play_link(snapshot uuid, enabled boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  token_value uuid;
BEGIN
  PERFORM s.id FROM spellsource.authoring_game_snapshots s
    JOIN spellsource.authoring_projects p ON p.id = s.project_id
    JOIN spellsource.authoring_playable_content c ON c.project_id=p.id
      AND c.version::text=s.trace_json->>'contentVersion'
    WHERE s.id=snapshot AND p.owner_sub=auth.subject() AND NOT p.is_archived FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Snapshot unavailable for sharing' USING ERRCODE='42501'; END IF;
  IF enabled THEN
    INSERT INTO spellsource.snapshot_play_links(snapshot_id) VALUES (snapshot)
      ON CONFLICT (snapshot_id) DO NOTHING;
    SELECT token INTO STRICT token_value FROM spellsource.snapshot_play_links WHERE snapshot_id=snapshot;
  ELSE
    DELETE FROM spellsource.snapshot_play_links WHERE snapshot_id=snapshot;
  END IF;
  RETURN jsonb_build_object('token',token_value);
END
$$;
REVOKE ALL ON FUNCTION spellsource.set_snapshot_play_link(uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.set_snapshot_play_link(uuid,boolean) TO website, spellsource_authoring_app;
