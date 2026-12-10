-- A preview captures its draft overlay and the public pool at one global cutoff.
CREATE TABLE spellsource.authoring_playable_content (
  version numeric(39,0) PRIMARY KEY,
  project_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  collection_version numeric(39,0) NOT NULL CHECK (collection_version < version),
  entries jsonb NOT NULL
);
ALTER TABLE spellsource.authoring_playable_content ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_playable_content FORCE ROW LEVEL SECURITY;
REVOKE ALL ON spellsource.authoring_playable_content FROM PUBLIC, website, spellsource_authoring_app;
GRANT INSERT, SELECT ON spellsource.authoring_playable_content TO admin;
