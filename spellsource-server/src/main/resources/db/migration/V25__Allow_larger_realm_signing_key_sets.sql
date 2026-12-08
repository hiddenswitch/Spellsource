-- Keycloak publishes retained signing keys alongside the active one.
CREATE OR REPLACE FUNCTION auth.sync_keycloak_jwks(
  jwks jsonb,
  expected_issuer text DEFAULT 'http://localhost:8080/realms/hiddenswitch',
  expected_audience text DEFAULT ''
) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  key jsonb;
  seen text[] := '{}';
  norm_aud text := coalesce(expected_audience, '');
BEGIN
  IF jsonb_typeof(jwks -> 'keys') IS DISTINCT FROM 'array'
     OR jsonb_array_length(jwks -> 'keys') NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'invalid signing-key set';
  END IF;
  PERFORM pg_advisory_xact_lock(791318941);
  FOR key IN SELECT value FROM jsonb_array_elements(jwks -> 'keys') LOOP
    IF key ->> 'kty' = 'RSA'
       AND coalesce(key ->> 'alg', 'RS256') = 'RS256'
       AND coalesce(key ->> 'use', 'sig') = 'sig'
       AND NOT (key ?| ARRAY['d', 'p', 'q', 'dp', 'dq', 'qi'])
       AND length(coalesce(key ->> 'kid', '')) BETWEEN 1 AND 256
       AND NOT ((key ->> 'kid') = ANY(seen)) THEN
      seen := array_append(
        seen,
        auth.register_jwk(key, expected_issuer, norm_aud, clock_timestamp() + interval '10 minutes')
      );
    END IF;
  END LOOP;
  IF array_length(seen, 1) IS NULL OR array_length(seen, 1) = 0 THEN
    RAISE EXCEPTION 'no valid RS256 signing keys found in JWKS';
  END IF;
  UPDATE auth.jwt_key
     SET not_after = least(coalesce(not_after, clock_timestamp() + interval '330 seconds'),
                           clock_timestamp() + interval '330 seconds')
   WHERE auth.jwt_key.issuer = expected_issuer
     AND auth.jwt_key.audience = norm_aud
     AND NOT (kid = ANY(seen));
  DELETE FROM auth.jwt_key
   WHERE auth.jwt_key.issuer = expected_issuer
     AND auth.jwt_key.audience = norm_aud
     AND not_after IS NOT NULL
     AND not_after < clock_timestamp();
  RETURN array_length(seen, 1);
END
$$;
