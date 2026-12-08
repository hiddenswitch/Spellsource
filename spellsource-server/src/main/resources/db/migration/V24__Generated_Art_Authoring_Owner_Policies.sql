CREATE POLICY authoring_app_view_art ON spellsource.generated_art
  FOR SELECT TO spellsource_authoring_app
  USING (owner = (SELECT auth.subject()));

CREATE POLICY authoring_app_insert_art ON spellsource.generated_art
  FOR INSERT TO spellsource_authoring_app
  WITH CHECK (owner = (SELECT auth.subject()) AND NOT is_archived);

CREATE POLICY authoring_app_update_art ON spellsource.generated_art
  FOR UPDATE TO spellsource_authoring_app
  USING (owner = (SELECT auth.subject()))
  WITH CHECK (owner = (SELECT auth.subject()));
