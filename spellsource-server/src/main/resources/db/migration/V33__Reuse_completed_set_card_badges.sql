-- Serialize completed batches within a thread, keeping the badge map and gallery rows in one transaction.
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
    PERFORM spellsource.register_project_art_asset(thread.project_id, item);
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
