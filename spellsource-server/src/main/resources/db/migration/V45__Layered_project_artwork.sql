-- Preserve native project files as private, immutable artwork revisions. A
-- converted copy has its own history even when the source is a single image.
CREATE TABLE spellsource.layered_art_revisions (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects ON DELETE CASCADE,
  source_key text NOT NULL CHECK (source_key ~ '^[a-f0-9]{64}$'),
  converted boolean NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  document bytea NOT NULL CHECK (octet_length(document) BETWEEN 128 AND 8388608
    AND substring(document from 5 for 2) = decode('e0a5','hex')),
  UNIQUE(project_id, source_key, converted, revision)
);
ALTER TABLE spellsource.layered_art_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.layered_art_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY layered_art_read ON spellsource.layered_art_revisions FOR SELECT USING (
  EXISTS (SELECT FROM spellsource.authoring_projects p WHERE p.id=project_id)
);
CREATE POLICY layered_art_write ON spellsource.layered_art_revisions FOR INSERT WITH CHECK (
  EXISTS (SELECT FROM spellsource.authoring_projects p WHERE p.id=project_id AND NOT p.is_archived
    AND (p.owner_sub=auth.subject() OR EXISTS (SELECT FROM spellsource.authoring_project_members m
      WHERE m.project_id=p.id AND m.user_sub=auth.subject() AND m.role IN ('OWNER','EDITOR'))))
);
COMMENT ON TABLE spellsource.layered_art_revisions IS E'@omit\nVersioned project artwork.';
GRANT SELECT, INSERT ON spellsource.layered_art_revisions TO website, spellsource_authoring_app;

CREATE FUNCTION spellsource.read_layered_art(target_project uuid, asset_key text, converted_copy boolean)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT replace(encode(document,'base64'),chr(10),'') FROM spellsource.layered_art_revisions
   WHERE project_id=target_project AND source_key=asset_key AND converted=converted_copy
   ORDER BY revision DESC LIMIT 1
$$;

CREATE FUNCTION spellsource.save_layered_art(target_project uuid, asset_key text, converted_copy boolean,
    request_id uuid, file_base64 text, target_card text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER AS $$
DECLARE
  head_id uuid;
  bytes bytea := decode(file_base64,'base64');
  existing spellsource.layered_art_revisions;
  next_revision bigint;
  card_entry jsonb;
BEGIN
  SELECT p.head_revision_id INTO STRICT head_id FROM spellsource.authoring_projects p
   WHERE p.id=target_project AND NOT p.is_archived AND
     (p.owner_sub=auth.subject() OR EXISTS (SELECT FROM spellsource.authoring_project_members m
      WHERE m.project_id=p.id AND m.user_sub=auth.subject() AND m.role IN ('OWNER','EDITOR'))) FOR UPDATE;
  SELECT * INTO existing FROM spellsource.layered_art_revisions WHERE id=request_id;
  IF FOUND THEN
    IF (existing.project_id,existing.source_key,existing.converted,existing.document)
        IS DISTINCT FROM (target_project,asset_key,converted_copy,bytes) THEN
      RAISE EXCEPTION 'Artwork save identifier was already used';
    END IF;
    RETURN jsonb_build_object('revision',existing.revision);
  END IF;
  SELECT coalesce(max(revision),0)+1 INTO next_revision FROM spellsource.layered_art_revisions
   WHERE project_id=target_project AND source_key=asset_key AND converted=converted_copy;
  INSERT INTO spellsource.layered_art_revisions(id,project_id,source_key,converted,revision,document)
    VALUES(request_id,target_project,asset_key,converted_copy,next_revision,bytes);
  IF target_card IS NOT NULL AND NOT converted_copy THEN
    SELECT cards_map -> target_card INTO card_entry FROM spellsource.authoring_revisions WHERE id=head_id;
    IF card_entry IS NOT NULL AND (card_entry->>'artHash'=asset_key OR
        asset_key=encode(sha256(convert_to('card:' || target_card,'UTF8')),'hex')) THEN
      PERFORM spellsource.commit_project_patch(target_project,head_id,
        jsonb_build_array(jsonb_build_object('op','add','path','/cards_map/' ||
          replace(replace(target_card,'~','~0'),'/','~1') || '/asepriteBase64','value',file_base64)),
        NULL,NULL,'Edited layered card artwork in Besprited','USER_EDIT');
    END IF;
  END IF;
  RETURN jsonb_build_object('revision',next_revision);
END $$;
REVOKE ALL ON FUNCTION spellsource.read_layered_art(uuid,text,boolean), spellsource.save_layered_art(uuid,text,boolean,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.read_layered_art(uuid,text,boolean), spellsource.save_layered_art(uuid,text,boolean,uuid,text,text) TO website, spellsource_authoring_app;
