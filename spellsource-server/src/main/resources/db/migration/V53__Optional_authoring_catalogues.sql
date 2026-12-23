-- Imported releases are separate from the ordinary Collection and its publication history.
CREATE TABLE spellsource.authoring_catalogue_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  digest text NOT NULL UNIQUE CHECK (digest ~ '^[0-9a-f]{64}$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload->'cards') = 'array' AND payload ? 'cards'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE spellsource.authoring_catalogue_formats (
  catalogue text NOT NULL CHECK (catalogue ~ '^[a-z0-9_-]{1,64}$'),
  format text NOT NULL CHECK (length(format) BETWEEN 1 AND 100),
  release_id uuid NOT NULL REFERENCES spellsource.authoring_catalogue_releases,
  PRIMARY KEY(catalogue,format)
);
ALTER TABLE spellsource.authoring_playable_content ADD COLUMN catalogue_release_id uuid
  REFERENCES spellsource.authoring_catalogue_releases;
REVOKE ALL ON spellsource.authoring_catalogue_releases, spellsource.authoring_catalogue_formats FROM PUBLIC, website, spellsource_authoring_app;
GRANT SELECT ON spellsource.authoring_catalogue_releases, spellsource.authoring_catalogue_formats TO admin;
GRANT INSERT ON spellsource.authoring_catalogue_releases TO admin;
GRANT INSERT, UPDATE, DELETE ON spellsource.authoring_catalogue_formats TO admin;

-- A release can replace the active formats without changing any saved game.
CREATE FUNCTION spellsource.install_authoring_catalogue(bundle jsonb) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  selected_key text := bundle->>'catalogueKey';
  data jsonb := bundle->'payload';
  checksum text := encode(sha256(convert_to(data::text,'UTF8')),'hex');
  release uuid;
BEGIN
  IF jsonb_typeof(data->'cards') IS DISTINCT FROM 'array' OR jsonb_array_length(data->'cards')=0
    OR jsonb_typeof(bundle->'formats') IS DISTINCT FROM 'array' OR jsonb_array_length(bundle->'formats')=0 THEN
    RAISE EXCEPTION 'A catalogue requires cards and formats';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(bundle->'formats') f
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(data->'cards') c
      WHERE c->>'type'='FORMAT' AND c->>'name'=f)) THEN
    RAISE EXCEPTION 'Unknown format in catalogue';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(selected_key, 0));
  INSERT INTO spellsource.authoring_catalogue_releases(digest,payload) VALUES (checksum,data)
    ON CONFLICT (digest) DO NOTHING;
  SELECT id INTO STRICT release FROM spellsource.authoring_catalogue_releases WHERE digest=checksum;
  DELETE FROM spellsource.authoring_catalogue_formats WHERE catalogue=selected_key;
  INSERT INTO spellsource.authoring_catalogue_formats(catalogue,format,release_id)
    SELECT selected_key, f, release FROM jsonb_array_elements_text(bundle->'formats') f;
  RETURN release;
END
$$;
REVOKE ALL ON FUNCTION spellsource.install_authoring_catalogue(jsonb) FROM PUBLIC, website, spellsource_authoring_app;
GRANT EXECUTE ON FUNCTION spellsource.install_authoring_catalogue(jsonb) TO admin;

-- These are operator-managed release data. Clients may only see summaries through the game service.
ALTER TABLE spellsource.authoring_catalogue_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_catalogue_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY catalogue_release_read ON spellsource.authoring_catalogue_releases FOR SELECT TO admin USING (true);
CREATE POLICY catalogue_release_install ON spellsource.authoring_catalogue_releases FOR INSERT TO admin WITH CHECK (true);
ALTER TABLE spellsource.authoring_catalogue_formats ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_catalogue_formats FORCE ROW LEVEL SECURITY;
CREATE POLICY catalogue_format_admin ON spellsource.authoring_catalogue_formats TO admin USING (true) WITH CHECK (true);
