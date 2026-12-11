-- A setup can be played more than once. Keep each real session on the original tool reply.
CREATE FUNCTION spellsource.record_workshop_match(target_thread uuid, tool_call text, match_session uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER AS $$
DECLARE
  game spellsource.authoring_live_sessions;
  msg spellsource.authoring_chat_messages;
  parts jsonb;
  ids jsonb;
  part jsonb;
  i integer;
BEGIN
  IF length(tool_call) NOT BETWEEN 1 AND 256 THEN RETURN false; END IF;
  SELECT * INTO game FROM spellsource.authoring_live_sessions
    WHERE id = match_session AND owner_sub = auth.subject();
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO msg FROM spellsource.authoring_chat_messages m
    WHERE m.thread_id = target_thread AND m.project_id = game.project_id
      AND m.author_sub = auth.subject() AND m.role = 'assistant'
      AND m.parts_json @> jsonb_build_array(jsonb_build_object('toolCallId',tool_call))
    ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  parts := msg.parts_json;
  FOR i IN 0..jsonb_array_length(parts)-1 LOOP
    part := parts->i;
    IF part->>'toolCallId' = tool_call AND
        (part->'output' ? 'matchSetup' OR part->'output'->'structured' ? 'matchSetup') THEN
      ids := coalesce(part->'workshopMatchSessionIds','[]'::jsonb);
      IF NOT ids @> jsonb_build_array(match_session::text) THEN
        parts := jsonb_set(parts, ARRAY[i::text,'workshopMatchSessionIds'], ids || jsonb_build_array(match_session::text));
        UPDATE spellsource.authoring_chat_messages SET parts_json = parts WHERE id = msg.id;
      END IF;
      RETURN true;
    END IF;
  END LOOP;
  RETURN false;
END
$$;
REVOKE ALL ON FUNCTION spellsource.record_workshop_match(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.record_workshop_match(uuid,text,uuid) TO website, spellsource_authoring_app, admin;

-- Return engine replay fields as text so the signed 64-bit RNG seed never passes through
-- JavaScript's double precision numbers. Keep the snapshot's immutable trace when provided.
CREATE FUNCTION spellsource.workshop_replay_text(match_project uuid, match_session uuid, saved_snapshot uuid)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER AS $$
  WITH traces(trace) AS (
    SELECT trace_json FROM spellsource.authoring_game_snapshots
    WHERE saved_snapshot IS NOT NULL AND id=saved_snapshot AND project_id=match_project AND created_by_sub=auth.subject()
    UNION ALL
    SELECT latest_trace_json FROM spellsource.authoring_live_sessions
    WHERE saved_snapshot IS NULL AND id=match_session AND project_id=match_project AND owner_sub=auth.subject()
  )
  SELECT (SELECT jsonb_object_agg(key, CASE key
    WHEN 'deckCardIds' THEN CASE WHEN jsonb_typeof(value)='array' THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('playerId',d->'playerId','cardIds',d->'cardIds') ORDER BY ord),'[]'::jsonb)
        FROM jsonb_array_elements(value) WITH ORDINALITY decks(d,ord)) ELSE 'null'::jsonb END
    WHEN 'mulligans' THEN CASE WHEN jsonb_typeof(value)='array' THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('playerId',m->'playerId','entityIds',m->'entityIds') ORDER BY ord),'[]'::jsonb)
        FROM jsonb_array_elements(value) WITH ORDINALITY mulligans(m,ord)) ELSE 'null'::jsonb END
    ELSE value END)
    FROM jsonb_each(trace) WHERE key IN ('id','version','seed','catalogueVersion','contentVersion','deckFormatName',
      'traceErrors','actions','deckCardIds','mulligans','heroClasses','startingHeroCardIds','deckFormatSets',
      'secondPlayerBonusCards','ruleCards'))::text FROM traces
$$;
REVOKE ALL ON FUNCTION spellsource.workshop_replay_text(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.workshop_replay_text(uuid,uuid,uuid) TO website, spellsource_authoring_app, admin;
