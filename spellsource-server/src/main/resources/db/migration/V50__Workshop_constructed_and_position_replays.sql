-- Each bot queue ticket has its own durable identity. A single tool reply may launch many games.
CREATE TABLE spellsource.workshop_constructed_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES spellsource.authoring_chat_messages ON DELETE CASCADE,
  owner_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  tool_call text NOT NULL,
  ticket_id bigint NOT NULL UNIQUE,
  game_id bigint UNIQUE,
  deck_id text NOT NULL,
  latest_trace jsonb
);
ALTER TABLE spellsource.workshop_constructed_matches ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_workshop_queue_match ON spellsource.workshop_constructed_matches
  FOR SELECT USING (owner_sub = (SELECT auth.subject()));
REVOKE ALL ON spellsource.workshop_constructed_matches FROM PUBLIC, website, spellsource_authoring_app;
GRANT SELECT ON spellsource.workshop_constructed_matches TO admin;
GRANT SELECT (id,project_id,message_id,owner_sub,tool_call,game_id) ON spellsource.workshop_constructed_matches TO website, spellsource_authoring_app;

-- Enqueue and reserve a reference in one transaction. Enforce the saved reply's selection again here.
CREATE FUNCTION spellsource.queue_workshop_match(target_message uuid, target_thread uuid, tool_call text, selected_queue text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  msg spellsource.authoring_chat_messages;
  setup jsonb;
  ticket bigint;
  archive uuid;
  actor text := auth.subject();
  selected_deck text;
  opponent_deck text;
BEGIN
  SELECT m.* INTO STRICT msg FROM spellsource.authoring_chat_messages m
    WHERE m.id=target_message AND m.thread_id=target_thread AND m.author_sub=actor
      AND m.role='assistant' AND m.status='COMPLETE'
      AND EXISTS (SELECT FROM spellsource.authoring_projects p WHERE p.id=m.project_id AND
        (p.owner_sub=actor OR EXISTS (SELECT FROM spellsource.authoring_project_members member
          WHERE member.project_id=p.id AND member.user_sub=actor AND member.role IN ('OWNER','EDITOR'))))
    FOR UPDATE;
  SELECT coalesce(part#>'{output,structured,matchSetup}',part#>'{output,matchSetup}') INTO STRICT setup
    FROM jsonb_array_elements(msg.parts_json) part WHERE part->>'toolCallId'=tool_call;
  IF setup->>'kind' IS DISTINCT FROM 'constructed' OR coalesce(setup->>'queueId',selected_queue) IS DISTINCT FROM selected_queue
      OR NOT EXISTS (SELECT FROM spellsource.matchmaking_queues q WHERE q.id=selected_queue AND q.bot_opponent AND NOT q.private_lobby) THEN
    RAISE EXCEPTION 'Unavailable constructed match setup';
  END IF;
  selected_deck := setup->>'deckId';
  opponent_deck := setup->>'botDeckId';
  IF NOT EXISTS (SELECT FROM spellsource.decks d WHERE d.id=selected_deck AND NOT d.trashed
      AND (d.created_by=actor OR d.is_premade OR EXISTS (SELECT FROM spellsource.deck_shares s
        WHERE s.deck_id=d.id AND s.share_recipient_id=actor AND NOT s.trashed_by_recipient)))
    OR (opponent_deck IS NOT NULL AND NOT EXISTS (SELECT FROM spellsource.decks d WHERE d.id=opponent_deck AND NOT d.trashed
      AND (d.created_by=actor OR d.is_premade OR EXISTS (SELECT FROM spellsource.deck_shares s
        WHERE s.deck_id=d.id AND s.share_recipient_id=actor AND NOT s.trashed_by_recipient)))) THEN
    RAISE EXCEPTION 'A selected deck is unavailable';
  END IF;
  INSERT INTO spellsource.matchmaking_tickets(user_id, deck_id, queue_id, bot_deck_id)
    VALUES (actor,selected_deck,selected_queue,opponent_deck)
    ON CONFLICT (user_id) DO NOTHING RETURNING ticket_id INTO ticket;
  IF ticket IS NULL THEN
    SELECT a.id INTO archive FROM spellsource.workshop_constructed_matches a
      JOIN spellsource.matchmaking_tickets t ON t.ticket_id=a.ticket_id
      WHERE t.user_id=actor AND a.owner_sub=actor AND a.message_id=msg.id AND a.tool_call=queue_workshop_match.tool_call;
    IF archive IS NOT NULL THEN RETURN archive; END IF;
    RAISE EXCEPTION 'A matchmaking request is already in progress';
  END IF;
  INSERT INTO spellsource.workshop_constructed_matches(project_id,message_id,owner_sub,tool_call,ticket_id,deck_id)
    VALUES (msg.project_id,msg.id,actor,tool_call,ticket,selected_deck) RETURNING id INTO archive;
  RETURN archive;
END
$$;
REVOKE ALL ON FUNCTION spellsource.queue_workshop_match(uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.queue_workshop_match(uuid,uuid,text,text) TO website, spellsource_authoring_app,admin;

-- Only the matchmaker knows which ticket actually produced the game. The numeric ID is never supplied by a browser.
ALTER TABLE spellsource.game_users ADD COLUMN matchmaking_ticket_id bigint;
CREATE FUNCTION spellsource.attach_workshop_queue_game() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
DECLARE
  archive spellsource.workshop_constructed_matches;
  parts jsonb;
  checkpoint jsonb;
  i integer;
BEGIN
  IF NOT EXISTS (SELECT FROM spellsource.workshop_constructed_matches WHERE ticket_id=NEW.matchmaking_ticket_id) THEN RETURN NEW; END IF;
  SELECT trace INTO checkpoint FROM spellsource.games WHERE id=NEW.game_id FOR UPDATE;
  UPDATE spellsource.workshop_constructed_matches SET game_id=NEW.game_id, latest_trace=checkpoint
    WHERE ticket_id=NEW.matchmaking_ticket_id AND owner_sub=NEW.user_id AND deck_id=NEW.deck_id AND game_id IS NULL
    RETURNING * INTO archive;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT m.parts_json INTO STRICT parts FROM spellsource.authoring_chat_messages m WHERE m.id=archive.message_id FOR UPDATE;
  FOR i IN 0..jsonb_array_length(parts)-1 LOOP
    IF parts->i->>'toolCallId'=archive.tool_call THEN
      UPDATE spellsource.authoring_chat_messages SET parts_json=jsonb_set(parts,ARRAY[i::text,'workshopMatchSessionIds'],
        coalesce(parts->i->'workshopMatchSessionIds','[]') || jsonb_build_array(archive.id::text)) WHERE id=archive.message_id;
      EXIT;
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION spellsource.attach_workshop_queue_game() FROM PUBLIC;
CREATE TRIGGER workshop_queue_game AFTER INSERT ON spellsource.game_users
  FOR EACH ROW WHEN (NEW.matchmaking_ticket_id IS NOT NULL) EXECUTE FUNCTION spellsource.attach_workshop_queue_game();

CREATE FUNCTION spellsource.checkpoint_workshop_queue_game() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
BEGIN
  UPDATE spellsource.workshop_constructed_matches SET latest_trace=NEW.trace WHERE game_id=NEW.id;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION spellsource.checkpoint_workshop_queue_game() FROM PUBLIC;
CREATE TRIGGER workshop_queue_checkpoint AFTER UPDATE OF trace ON spellsource.games
  FOR EACH ROW WHEN (NEW.trace IS NOT NULL) EXECUTE FUNCTION spellsource.checkpoint_workshop_queue_game();

CREATE FUNCTION spellsource.workshop_queue_game(archive uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog AS $$
  SELECT game_id::text FROM spellsource.workshop_constructed_matches WHERE id=archive AND owner_sub=auth.subject() AND latest_trace ? 'seed'
$$;
REVOKE ALL ON FUNCTION spellsource.workshop_queue_game(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.workshop_queue_game(uuid) TO website,spellsource_authoring_app,admin;

CREATE FUNCTION spellsource.workshop_constructed_replay(match_project uuid, archive uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH traces(trace) AS (SELECT latest_trace FROM spellsource.workshop_constructed_matches
    WHERE id=archive AND project_id=match_project AND owner_sub=auth.subject())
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
REVOKE ALL ON FUNCTION spellsource.workshop_constructed_replay(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.workshop_constructed_replay(uuid,uuid) TO website,spellsource_authoring_app,admin;

-- A parked seat always belongs to the reply where it first started, even after a browser refresh.
ALTER TABLE spellsource.authoring_live_sessions
  ADD COLUMN source_message_id uuid REFERENCES spellsource.authoring_chat_messages(id) ON DELETE SET NULL,
  ADD COLUMN source_tool_call text;
WITH previous AS (
  SELECT DISTINCT ON (session_id) session_id,m.id,m.project_id,m.author_sub,part->>'toolCallId' tool_call
  FROM spellsource.authoring_chat_messages m
    CROSS JOIN LATERAL jsonb_array_elements(m.parts_json) part
    CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(part->'workshopMatchSessionIds')='array'
      THEN part->'workshopMatchSessionIds' ELSE '[]' END) sessions(session_id)
  JOIN spellsource.authoring_live_sessions game ON game.id::text=sessions.session_id
    AND game.project_id=m.project_id AND game.owner_sub=m.author_sub
  WHERE m.role='assistant' AND part ? 'toolCallId'
  ORDER BY session_id,m.created_at,m.id
)
UPDATE spellsource.authoring_live_sessions s SET source_message_id=p.id,source_tool_call=p.tool_call
FROM previous p WHERE s.id::text=p.session_id AND s.project_id=p.project_id AND s.owner_sub=p.author_sub;

CREATE FUNCTION spellsource.record_workshop_position(target_message uuid,target_thread uuid,tool_call text,match_session uuid,position_id uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  game spellsource.authoring_live_sessions;
  msg spellsource.authoring_chat_messages;
  part jsonb;
  data jsonb;
  ids jsonb;
  i integer;
BEGIN
  SELECT * INTO game FROM spellsource.authoring_live_sessions WHERE id=match_session AND owner_sub=auth.subject() FOR UPDATE;
  IF NOT FOUND OR game.origin_snapshot_id IS DISTINCT FROM position_id THEN RETURN false; END IF;
  IF game.source_message_id IS NOT NULL AND
     (game.source_message_id IS DISTINCT FROM target_message OR game.source_tool_call IS DISTINCT FROM tool_call)
    THEN RETURN false; END IF;
  SELECT * INTO msg FROM spellsource.authoring_chat_messages WHERE id=target_message AND thread_id=target_thread AND
    author_sub=auth.subject() AND project_id=game.project_id AND role='assistant' AND status='COMPLETE' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  FOR i IN 0..jsonb_array_length(msg.parts_json)-1 LOOP
    part := msg.parts_json->i;
    IF part->>'toolCallId' IS DISTINCT FROM tool_call THEN CONTINUE; END IF;
    data := coalesce(part#>'{output,structured}',part->'output');
    IF (data ? 'matchSetup' AND (data#>>'{matchSetup,fromSnapshotId}') IS NOT DISTINCT FROM position_id::text)
       OR (data->>'kind'='data-liveSession' AND data#>>'{session,projectId}'=game.project_id::text
           AND (data#>>'{session,originSnapshotId}') IS NOT DISTINCT FROM position_id::text)
       OR (position_id IS NOT NULL AND (data#>>'{snapshot,id}'=position_id::text OR
           (data->>'operation'='list_snapshots' AND data->'snapshots' @> jsonb_build_array(jsonb_build_object('id',position_id::text))))) THEN
      IF game.source_message_id IS NULL THEN
        UPDATE spellsource.authoring_live_sessions SET source_message_id=msg.id,source_tool_call=tool_call WHERE id=game.id;
      END IF;
      ids := coalesce(part->'workshopMatchSessionIds','[]');
      IF NOT ids @> jsonb_build_array(game.id::text) THEN
        part := jsonb_set(part,'{workshopMatchSessionIds}',ids || jsonb_build_array(game.id::text));
        IF position_id IS NOT NULL THEN
          part := jsonb_set(part,'{workshopMatchPositions}',coalesce(part->'workshopMatchPositions','{}') ||
            jsonb_build_object(game.id::text,position_id::text));
        END IF;
        UPDATE spellsource.authoring_chat_messages SET parts_json=jsonb_set(msg.parts_json,ARRAY[i::text],part) WHERE id=msg.id;
      END IF;
      RETURN true;
    END IF;
  END LOOP;
  RETURN false;
END
$$;
REVOKE ALL ON FUNCTION spellsource.record_workshop_position(uuid,uuid,text,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.record_workshop_position(uuid,uuid,text,uuid,uuid) TO website,spellsource_authoring_app,admin;

CREATE FUNCTION spellsource.recover_workshop_queue_seat(target_message uuid, tool_call text, active_game text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT a.id FROM spellsource.workshop_constructed_matches a
    WHERE a.owner_sub=auth.subject() AND a.message_id=target_message AND a.tool_call=$2 AND a.game_id::text=active_game AND a.latest_trace ? 'seed'
$$;
REVOKE ALL ON FUNCTION spellsource.recover_workshop_queue_seat(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.recover_workshop_queue_seat(uuid,text,text) TO website,spellsource_authoring_app,admin;
