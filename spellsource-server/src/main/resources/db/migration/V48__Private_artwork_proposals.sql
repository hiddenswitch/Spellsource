-- Thread badges are private conversation history. Only an explicit save registers a project asset.
CREATE OR REPLACE FUNCTION spellsource.append_art_series(target_thread uuid, items jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER AS $$
DECLARE
  thread spellsource.authoring_chat_threads;
  context jsonb;
  series_index integer;
  letter_index integer;
  prefix text := '';
  badge text;
  item jsonb;
  allocated jsonb := '[]'::jsonb;
BEGIN
  IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items) NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'An art series requires one to eight images';
  END IF;
  SELECT * INTO STRICT thread FROM spellsource.authoring_chat_threads WHERE id = target_thread FOR UPDATE;
  context := '{"nextSeriesIndex":0,"badges":{}}'::jsonb || thread.generation_context_json;
  -- Multiple chat observers can receive the same completed set-card render.
  IF jsonb_array_length(items) = 1 AND items->0->>'cardKey' IS NOT NULL
      AND items->0->>'renderJobId' IS NOT NULL THEN
    SELECT value INTO item FROM jsonb_each(context->'badges')
      WHERE value->>'renderJobId' = items->0->>'renderJobId'
        AND value->>'cardKey' = items->0->>'cardKey'
        AND value->>'sha256' = items->0->>'sha256' LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('nextContext', context, 'allocated', jsonb_build_array(item),
        'seriesPrefix', regexp_replace(item->>'badge', '[0-9]+$', ''));
    END IF;
  END IF;
  series_index := (context->>'nextSeriesIndex')::integer;
  letter_index := series_index;
  LOOP
    prefix := chr(65 + letter_index % 26) || prefix;
    letter_index := letter_index / 26 - 1;
    EXIT WHEN letter_index < 0;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(items) LOOP
    badge := prefix || (jsonb_array_length(allocated) + 1)::text;
    item := item || jsonb_build_object('badge', badge);
    allocated := allocated || jsonb_build_array(item);
    context := jsonb_set(context, ARRAY['badges', badge], item);
  END LOOP;
  context := jsonb_set(context, '{nextSeriesIndex}', to_jsonb(series_index + 1));
  UPDATE spellsource.authoring_chat_threads SET generation_context_json = context WHERE id = target_thread;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cannot update gallery thread'; END IF;
  RETURN jsonb_build_object('nextContext', context, 'allocated', allocated, 'seriesPrefix', prefix);
END
$$;
REVOKE ALL ON FUNCTION spellsource.append_art_series(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.append_art_series(uuid, jsonb) TO website, spellsource_authoring_app, admin;

CREATE OR REPLACE FUNCTION spellsource.register_project_art_asset(target_project uuid, entry jsonb)
RETURNS spellsource.authoring_art_assets
LANGUAGE plpgsql VOLATILE SECURITY INVOKER AS $$
DECLARE
  hash text := entry->>'sha256';
  private_name text := entry->>'privateUploadName';
  asset spellsource.authoring_art_assets;
BEGIN
  IF private_name IS NOT NULL AND (
    hash IS NULL OR hash !~ '^[a-f0-9]{64}$' OR left(private_name, 65) <> hash || '-'
    OR private_name !~ '^[a-f0-9]{64}-[a-zA-Z0-9_-]{1,80}[.]png$'
  ) THEN
    RAISE EXCEPTION 'Invalid private image reference';
  END IF;
  INSERT INTO spellsource.authoring_art_assets (
    project_id, sha256, owner_sub, s3_key_1x, s3_key_preview_8x, s3_key_raw,
    art_w, art_h, scale, model_uri, prompt, seed, rank_score
  ) VALUES (
    target_project, hash, auth.subject(),
    CASE WHEN private_name IS NULL THEN 'sha256/' || hash || '.png'
      ELSE 'users/' || auth.subject() || '/uploads/' || private_name END,
    CASE WHEN private_name IS NULL AND entry->>'modelUri' <> 'pixel-canvas-editor' THEN 'preview8x/' || hash || '.png' END,
    CASE WHEN private_name IS NULL AND entry->>'modelUri' <> 'pixel-canvas-editor' THEN 'raw/' || hash || '.png' END,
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
