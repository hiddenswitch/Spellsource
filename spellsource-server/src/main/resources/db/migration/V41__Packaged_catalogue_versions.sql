CREATE TABLE spellsource.packaged_catalogues (
  digest bytea PRIMARY KEY,
  catalogue jsonb NOT NULL
);
CREATE TABLE spellsource.packaged_catalogue_versions (
  version numeric(39,0) PRIMARY KEY,
  digest bytea NOT NULL REFERENCES spellsource.packaged_catalogues
);
REVOKE ALL ON spellsource.packaged_catalogues, spellsource.packaged_catalogue_versions
FROM PUBLIC, website, spellsource_authoring_app;

-- Called by the migration job. Rolling game servers only read this history.
CREATE FUNCTION spellsource.install_packaged_catalogue(payload jsonb) RETURNS numeric
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  new_digest bytea := sha256(convert_to(payload::text, 'UTF8'));
  previous spellsource.packaged_catalogue_versions;
  cutoff numeric;
BEGIN
  IF jsonb_typeof(payload -> 'cards') IS DISTINCT FROM 'array'
     OR jsonb_array_length(payload -> 'cards') = 0 THEN
    RAISE EXCEPTION 'Packaged catalogue is empty';
  END IF;
  PERFORM version FROM spellsource.content_clock WHERE singleton FOR UPDATE;
  SELECT * INTO previous FROM spellsource.packaged_catalogue_versions ORDER BY version DESC LIMIT 1;
  IF FOUND AND previous.digest = new_digest THEN RETURN previous.version; END IF;
  IF previous.version IS NULL THEN
    cutoff := 1;
  ELSE
    UPDATE spellsource.content_clock SET version = version + 1, writer = pg_current_xact_id()
      WHERE singleton RETURNING version INTO cutoff;
  END IF;
  INSERT INTO spellsource.packaged_catalogues VALUES (new_digest, payload) ON CONFLICT DO NOTHING;
  INSERT INTO spellsource.packaged_catalogue_versions VALUES (cutoff, new_digest);
  RETURN cutoff;
END
$$;
REVOKE ALL ON FUNCTION spellsource.install_packaged_catalogue(jsonb) FROM PUBLIC, website, spellsource_authoring_app;
GRANT EXECUTE ON FUNCTION spellsource.install_packaged_catalogue(jsonb) TO admin;
GRANT SELECT ON spellsource.packaged_catalogues, spellsource.packaged_catalogue_versions,
  spellsource.content_clock, spellsource.published_card_history, spellsource.publication_cards,
  spellsource.authoring_publications TO admin;
GRANT INSERT ON spellsource.packaged_catalogues, spellsource.packaged_catalogue_versions TO admin;
GRANT UPDATE ON spellsource.content_clock TO admin;
