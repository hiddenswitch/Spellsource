-- Support comma-separated trusted issuers in auth.jwt_key.issuer during canonical domain cutovers
-- (e.g., https://login.spellsource.com/realms/hiddenswitch,https://login.playspellsource.com/realms/hiddenswitch)
-- while keeping single-issuer equality semantics when a single issuer is registered.
CREATE OR REPLACE FUNCTION auth.verify_jwt(token text) RETURNS jsonb
  LANGUAGE plpgsql STABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
DECLARE
  parts text[];
  header jsonb;
  payload jsonb;
  trusted auth.jwt_key;
  audience_named boolean;
  issuer_trusted boolean;
  moment numeric := extract(epoch FROM clock_timestamp());
  skew constant numeric := 30;
BEGIN
  IF token IS NULL OR token = '' OR length(token) > 131072 THEN RETURN NULL; END IF;
  parts := string_to_array(token, '.');
  IF cardinality(parts) <> 3 THEN RETURN NULL; END IF;
  header := convert_from(auth.base64url_decode(parts[1]), 'UTF8')::jsonb;
  IF jsonb_typeof(header) <> 'object'
     OR header ->> 'alg' IS DISTINCT FROM 'RS256'
     OR header ? 'crit' THEN
    RETURN NULL;
  END IF;
  SELECT * INTO trusted FROM auth.jwt_key WHERE kid = header ->> 'kid';
  IF NOT FOUND OR (trusted.not_after IS NOT NULL AND trusted.not_after <= clock_timestamp()) THEN
    RETURN NULL;
  END IF;
  IF NOT coalesce(auth.rs256_valid(
        convert_to(parts[1] || '.' || parts[2], 'UTF8'),
        auth.base64url_decode(parts[3]),
        trusted.modulus,
        trusted.modulus_bytes
      ), false) THEN
    RETURN NULL;
  END IF;
  payload := convert_from(auth.base64url_decode(parts[2]), 'UTF8')::jsonb;
  IF jsonb_typeof(payload) <> 'object' THEN RETURN NULL; END IF;

  IF trusted.audience = '' OR trusted.audience = '*' THEN
    audience_named := true;
  ELSE
    audience_named := CASE jsonb_typeof(payload -> 'aud')
      WHEN 'string' THEN (payload ->> 'aud') = trusted.audience
      WHEN 'array' THEN (payload -> 'aud') ? trusted.audience
      ELSE false
    END OR coalesce(payload ->> 'azp', '') = trusted.audience;
  END IF;

  issuer_trusted := jsonb_typeof(payload -> 'iss') = 'string'
    AND coalesce(payload ->> 'iss', '') <> ''
    AND (payload ->> 'iss') = ANY(
      array_remove(
        ARRAY(SELECT btrim(u) FROM unnest(string_to_array(trusted.issuer, ',')) AS u),
        ''
      )
    );

  IF NOT audience_named
     OR NOT issuer_trusted
     OR jsonb_typeof(payload -> 'exp') IS DISTINCT FROM 'number'
     OR (payload ->> 'exp')::numeric + skew <= moment
     OR (payload ? 'nbf' AND (jsonb_typeof(payload -> 'nbf') <> 'number' OR (payload ->> 'nbf')::numeric - skew > moment))
     OR jsonb_typeof(payload -> 'sub') IS DISTINCT FROM 'string'
     OR coalesce(payload ->> 'sub', '') = ''
     OR (payload ->> 'sub') ~ '[[:cntrl:]]'
  THEN
    RETURN NULL;
  END IF;
  RETURN payload;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END
$$;

GRANT EXECUTE ON FUNCTION auth.verify_jwt(text) TO PUBLIC;

CREATE OR REPLACE FUNCTION spellsource.save_card(card_id text, workspace jsonb, "json" jsonb) RETURNS spellsource.cards
  LANGUAGE plpgsql VOLATILE
AS $$
DECLARE
  card              spellsource.cards;
  const_website_uri text := 'https://spellsource.com/card-editor';
BEGIN
  card := spellsource.get_latest_card(card_id, false);

  IF (card IS NULL) THEN
    INSERT INTO spellsource.cards (id, created_by, blockly_workspace, card_script, uri)
    VALUES (card_id, spellsource.get_user_id(), workspace, "json", const_website_uri)
    RETURNING * INTO card;
  ELSE
    UPDATE spellsource.cards
    SET blockly_workspace = workspace,
        card_script       = "json",
        last_modified     = now()
    WHERE cards.succession = card.succession;
  END IF;

  RETURN card;
END;
$$;
