CREATE TABLE spellsource.author_palettes (
  owner_sub text NOT NULL DEFAULT auth.subject(),
  name text NOT NULL CHECK (name = lower(btrim(name)) AND length(name) BETWEEN 1 AND 80),
  colors text[] NOT NULL CHECK (cardinality(colors) BETWEEN 1 AND 256 AND array_position(colors, NULL) IS NULL
      AND array_to_string(colors, ',') ~ '^#[0-9A-Fa-f]{6}(,#[0-9A-Fa-f]{6})*$'),
  preferred boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (owner_sub, name)
);
ALTER TABLE spellsource.author_palettes ENABLE ROW LEVEL SECURITY;
CREATE POLICY palette_owner ON spellsource.author_palettes
  USING (owner_sub = auth.subject()) WITH CHECK (owner_sub = auth.subject());
GRANT SELECT, INSERT, UPDATE ON spellsource.author_palettes TO website, spellsource_authoring_app;

CREATE FUNCTION spellsource.save_author_palette(palette_name text, hex_colors text[], is_preferred boolean DEFAULT NULL)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER AS $$
  WITH saved AS (
    INSERT INTO spellsource.author_palettes(name,colors,preferred)
    VALUES(lower(btrim(palette_name)),hex_colors,coalesce(is_preferred,false))
    ON CONFLICT(owner_sub,name) DO UPDATE SET colors=excluded.colors,
      preferred=coalesce(is_preferred,spellsource.author_palettes.preferred),
      revision=spellsource.author_palettes.revision+1
    RETURNING name, colors, preferred, revision
  ) SELECT to_jsonb(saved) FROM saved;
$$;
CREATE FUNCTION spellsource.my_author_palettes() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('name',name,'colors',colors,'preferred',preferred,'revision',revision)
         ORDER BY preferred DESC, name), '[]'::jsonb) FROM spellsource.author_palettes WHERE owner_sub=auth.subject();
$$;
REVOKE ALL ON FUNCTION spellsource.my_author_palettes(), spellsource.save_author_palette(text,text[],boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION spellsource.my_author_palettes(), spellsource.save_author_palette(text,text[],boolean)
  TO website, spellsource_authoring_app;
