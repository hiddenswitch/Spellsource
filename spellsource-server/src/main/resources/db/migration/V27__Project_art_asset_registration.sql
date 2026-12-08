-- The object store deduplicates the PNG by hash. Each project owns its gallery metadata.
ALTER TABLE spellsource.authoring_art_assets
  DROP CONSTRAINT authoring_art_assets_pkey,
  ADD PRIMARY KEY (project_id, sha256);

CREATE FUNCTION spellsource.register_project_art_asset(target_project uuid, entry jsonb)
RETURNS spellsource.authoring_art_assets
LANGUAGE plpgsql VOLATILE SECURITY INVOKER AS $$
DECLARE
  hash text := entry->>'sha256';
  asset spellsource.authoring_art_assets;
BEGIN
  INSERT INTO spellsource.authoring_art_assets (
    project_id, sha256, owner_sub, s3_key_1x, s3_key_preview_8x, s3_key_raw,
    art_w, art_h, scale, model_uri, prompt, seed, rank_score
  ) VALUES (
    target_project, hash, auth.subject(), 'sha256/' || hash || '.png',
    CASE WHEN entry->>'modelUri' <> 'pixel-canvas-editor' THEN 'preview8x/' || hash || '.png' END,
    CASE WHEN entry->>'modelUri' <> 'pixel-canvas-editor' THEN 'raw/' || hash || '.png' END,
    (entry->>'width')::int, (entry->>'height')::int, (entry->>'scale')::int,
    entry->>'modelUri', entry->>'prompt', (entry->>'seed')::bigint, (entry->>'rankScore')::real
  )
  ON CONFLICT (project_id, sha256) DO NOTHING
  RETURNING * INTO asset;
  IF NOT FOUND THEN
    SELECT * INTO STRICT asset FROM spellsource.authoring_art_assets a
      WHERE a.project_id = target_project AND a.sha256 = hash;
  END IF;
  RETURN asset;
END
$$;
REVOKE ALL ON FUNCTION spellsource.register_project_art_asset(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.register_project_art_asset(uuid, jsonb)
  TO website, spellsource_authoring_app, admin;
