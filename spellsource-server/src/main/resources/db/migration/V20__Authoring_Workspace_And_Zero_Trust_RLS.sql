-- V20: Authoring Workspace Schema, Zero-Trust In-Database RS256 JWT Verification,
-- Non-Recursive FORCE ROW LEVEL SECURITY, Optimistic 3-Way CAS Patch Merge,
-- Spreadsheet Bulk Recode Batches, and Streaming Chat Recovery.

-- ─── 1. Roles & Schema Bootstrap ─────────────────────────────────────────────

DO $$
BEGIN
  CREATE ROLE website;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE ROLE admin WITH CREATEDB CREATEROLE LOGIN BYPASSRLS;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE ROLE spellsource_authoring_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER ROLE spellsource_authoring_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

DO $$
BEGIN
  CREATE ROLE spellsource_jwks_sync NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER ROLE spellsource_jwks_sync NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO PUBLIC;

-- ─── 2. In-Database RS256 JWT Verification & Transaction Memoization ─────────

CREATE TABLE IF NOT EXISTS auth.jwt_key (
  kid text PRIMARY KEY,
  issuer text NOT NULL,
  audience text NOT NULL DEFAULT '',
  modulus numeric NOT NULL CHECK (modulus > 0 AND scale(modulus) = 0),
  modulus_bytes integer NOT NULL CHECK (modulus_bytes BETWEEN 256 AND 1024),
  exponent integer NOT NULL CHECK (exponent = 65537),
  not_after timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON auth.jwt_key FROM PUBLIC;
GRANT SELECT ON auth.jwt_key TO PUBLIC;
GRANT ALL ON auth.jwt_key TO admin;

CREATE OR REPLACE FUNCTION auth.base64url_decode(value text) RETURNS bytea
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN value ~ '^[A-Za-z0-9_-]*$' AND length(value) % 4 <> 1
    THEN decode(translate(value, '-_', '+/') || repeat('=', (4 - length(value) % 4) % 4), 'base64') END
$$;

CREATE OR REPLACE FUNCTION auth.bytes_to_numeric(value bytea) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
AS $$
DECLARE
  result numeric := 0;
  hex text := encode(value, 'hex');
  position integer := 1;
  chunk text;
BEGIN
  WHILE position <= length(hex) LOOP
    chunk := substr(hex, position, 14);
    result := result * (ARRAY[256, 65536, 16777216, 4294967296, 1099511627776, 281474976710656, 72057594037927936]::numeric[])[length(chunk) / 2]
              + ('x' || lpad(chunk, 16, '0'))::bit(64)::bigint;
    position := position + 14;
  END LOOP;
  RETURN result;
END
$$;

CREATE OR REPLACE FUNCTION auth.register_jwk(
  jwk jsonb,
  key_issuer text,
  key_audience text DEFAULT '',
  expires timestamptz DEFAULT NULL
) RETURNS text
  LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
DECLARE
  n bytea := auth.base64url_decode(jwk ->> 'n');
BEGIN
  IF jwk ->> 'kty' <> 'RSA'
     OR coalesce(jwk ->> 'alg', 'RS256') <> 'RS256'
     OR jwk ->> 'kid' IS NULL
     OR n IS NULL THEN
    RAISE EXCEPTION 'not an RS256 public key with a kid';
  END IF;
  IF get_byte(n, 0) = 0 THEN
    n := substring(n FROM 2);
  END IF;
  INSERT INTO auth.jwt_key(kid, issuer, audience, modulus, modulus_bytes, exponent, not_after)
  VALUES (
    jwk ->> 'kid',
    key_issuer,
    coalesce(key_audience, ''),
    auth.bytes_to_numeric(n),
    length(n),
    auth.bytes_to_numeric(auth.base64url_decode(jwk ->> 'e'))::integer,
    expires
  )
  ON CONFLICT (kid) DO UPDATE SET
    issuer = excluded.issuer,
    audience = excluded.audience,
    modulus = excluded.modulus,
    modulus_bytes = excluded.modulus_bytes,
    exponent = excluded.exponent,
    not_after = excluded.not_after;
  RETURN jwk ->> 'kid';
END
$$;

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
     OR jsonb_array_length(jwks -> 'keys') NOT BETWEEN 1 AND 16 THEN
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

-- RSASSA-PKCS1-v1_5 with SHA-256 and e = 65537.
CREATE OR REPLACE FUNCTION auth.rs256_valid(
  message bytea,
  signature bytea,
  modulus numeric,
  modulus_bytes integer
) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog
AS $$
DECLARE
  s numeric;
  m numeric;
BEGIN
  IF length(signature) <> modulus_bytes THEN RETURN false; END IF;
  s := auth.bytes_to_numeric(signature);
  IF s >= modulus THEN RETURN false; END IF;
  m := s;
  FOR square IN 1..16 LOOP
    m := (m * m) % modulus;
  END LOOP;
  m := (m * s) % modulus;
  RETURN m = auth.bytes_to_numeric(
    '\x0001'::bytea || decode(repeat('ff', modulus_bytes - 54), 'hex')
    || '\x003031300d060960864801650304020105000420'::bytea || sha256(message));
END
$$;

CREATE OR REPLACE FUNCTION auth.verify_jwt(token text) RETURNS jsonb
  LANGUAGE plpgsql STABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
DECLARE
  parts text[];
  header jsonb;
  payload jsonb;
  trusted auth.jwt_key;
  audience_named boolean;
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

  IF NOT audience_named
     OR payload ->> 'iss' IS DISTINCT FROM trusted.issuer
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

CREATE OR REPLACE FUNCTION auth.normalize_claims(payload jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN payload IS NULL THEN
    '{"sub": "", "email": "", "preferred_username": "", "email_verified": false}'::jsonb
  ELSE
    jsonb_build_object(
      'sub', payload ->> 'sub',
      'exp', payload -> 'exp',
      'email', CASE WHEN jsonb_typeof(payload -> 'email') = 'string'
                    AND length(payload ->> 'email') BETWEEN 1 AND 320
                    AND (payload ->> 'email') !~ '[[:cntrl:]]'
               THEN payload ->> 'email' ELSE '' END,
      'preferred_username', coalesce(payload ->> 'preferred_username', ''),
      'email_verified', coalesce(payload -> 'email_verified' = 'true'::jsonb, false)
    )
  END
$$;

CREATE TABLE IF NOT EXISTS auth.memo_key (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  secret bytea NOT NULL
);
REVOKE ALL ON auth.memo_key FROM PUBLIC;
INSERT INTO auth.memo_key(secret)
SELECT sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8'))
ON CONFLICT (only_row) DO NOTHING;

-- Transaction-memoized verified JWT claims.
-- For dedicated NOBYPASSRLS role `spellsource_authoring_app`, strictly requires
-- a signature-verified RS256 JWT in `spellsource.jwt` (zero `user.id` fallback).
-- Legacy fallback to `user.id` applies ONLY when `spellsource.jwt` is unset AND
-- current_user is `website`, `admin`, or `postgres` for existing integration tests.
CREATE OR REPLACE FUNCTION auth.claims() RETURNS jsonb
  LANGUAGE plpgsql STABLE PARALLEL RESTRICTED SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  token text := coalesce(current_setting('spellsource.jwt', true), '');
  legacy_user text;
  caller_role text := session_user;
  active_role text := current_setting('role', true);
  effective_role text;
  remembered text;
  secret bytea;
  scope bytea;
  result jsonb;
BEGIN
  -- Determine active role inside SET LOCAL ROLE transactions:
  -- Notice inside SECURITY DEFINER, `current_user` is the function owner,
  -- whereas `current_setting('role', true)` reflects `SET [LOCAL] ROLE <r>`
  -- (or `'none'` / `''` when no SET ROLE is active, falling back to `session_user`).
  IF active_role IS NOT NULL AND active_role <> '' AND active_role <> 'none' THEN
    effective_role := active_role;
  ELSE
    effective_role := caller_role;
  END IF;

  IF token = '' THEN
    IF effective_role IN ('website', 'admin', 'postgres') THEN
      legacy_user := nullif(current_setting('user.id', true), '');
      IF legacy_user IS NOT NULL THEN
        RETURN jsonb_build_object(
          'sub', legacy_user,
          'email', '',
          'preferred_username', '',
          'email_verified', false,
          'legacy_fallback', true
        );
      END IF;
    END IF;
    RETURN auth.normalize_claims(NULL);
  END IF;

  SELECT k.secret INTO STRICT secret FROM auth.memo_key k;
  scope := convert_to(pg_backend_pid()::text || ':' || transaction_timestamp()::text, 'UTF8')
           || sha256(convert_to(token, 'UTF8'));
  remembered := coalesce(current_setting('spellsource.jwt_claims', true), '');
  IF remembered <> ''
     AND current_setting('spellsource.jwt_claims_tag', true)
         = encode(sha256(secret || sha256(secret || scope || convert_to(':claims:' || remembered, 'UTF8'))), 'hex') THEN
    IF (remembered::jsonb ->> 'exp')::numeric + 30 > extract(epoch FROM clock_timestamp()) THEN
      RETURN remembered::jsonb;
    END IF;
  END IF;

  result := auth.normalize_claims(auth.verify_jwt(token));
  IF result ->> 'sub' <> '' THEN
    SELECT CASE WHEN k.not_after IS NOT NULL
                THEN jsonb_set(result, '{exp}', to_jsonb(least((result ->> 'exp')::numeric,
                               extract(epoch FROM k.not_after) - 30)))
                ELSE result END
      INTO result
      FROM auth.jwt_key k
     WHERE k.kid = (convert_from(auth.base64url_decode(split_part(token, '.', 1)), 'UTF8')::jsonb ->> 'kid');
  END IF;

  remembered := result::text;
  PERFORM set_config('spellsource.jwt_claims', remembered, true),
          set_config(
            'spellsource.jwt_claims_tag',
            encode(sha256(secret || sha256(secret || scope || convert_to(':claims:' || remembered, 'UTF8'))), 'hex'),
            true
          );
  RETURN result;
END
$$;

-- Returns the verified subject ID, or NULL when unauthenticated / invalid token.
-- Returning NULL (rather than '') ensures `col = (SELECT auth.subject())` always
-- evaluates to UNKNOWN/false for unauthenticated callers.
CREATE OR REPLACE FUNCTION auth.subject() RETURNS text
  LANGUAGE sql STABLE PARALLEL RESTRICTED SET search_path = pg_catalog
AS $$
  SELECT nullif(auth.claims() ->> 'sub', '')
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA auth FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  auth.base64url_decode(text),
  auth.bytes_to_numeric(bytea),
  auth.rs256_valid(bytea, bytea, numeric, integer),
  auth.verify_jwt(text),
  auth.normalize_claims(jsonb),
  auth.claims(),
  auth.subject()
TO PUBLIC;

GRANT EXECUTE ON FUNCTION auth.register_jwk(jsonb, text, text, timestamptz) TO admin;
GRANT EXECUTE ON FUNCTION auth.sync_keycloak_jwks(jsonb, text, text) TO spellsource_jwks_sync, admin;

-- ─── 3. Authoring Workspace Tables (11 Tables in `spellsource`) ──────────────

-- 3.1 authoring_projects
CREATE TABLE IF NOT EXISTS spellsource.authoring_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (length(btrim(slug)) BETWEEN 1 AND 160),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  scope text NOT NULL DEFAULT 'SINGLE_CARD'
    CHECK (scope IN ('SINGLE_CARD', 'HERO_CLASS_OR_SET', 'ROGUE_ENCOUNTER')),
  head_revision_id uuid,
  default_style_sheet_art_hash text,
  default_palette_hexes text[] NOT NULL DEFAULT '{}'::text[],
  is_archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (owner_sub, slug),
  UNIQUE (id, owner_sub)
);
CREATE INDEX IF NOT EXISTS idx_authoring_projects_owner ON spellsource.authoring_projects(owner_sub, updated_at DESC);

-- 3.2 authoring_project_members (denormalized `project_owner_sub` prevents RLS self-join recursion)
CREATE TABLE IF NOT EXISTS spellsource.authoring_project_members (
  project_id uuid NOT NULL,
  user_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  project_owner_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('OWNER', 'EDITOR', 'VIEWER')),
  invited_by_sub varchar(36) REFERENCES keycloak.user_entity(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, user_sub),
  FOREIGN KEY (project_id, project_owner_sub)
    REFERENCES spellsource.authoring_projects (id, owner_sub)
    ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_authoring_project_members_user ON spellsource.authoring_project_members(user_sub, project_id);

CREATE OR REPLACE FUNCTION spellsource.trg_authoring_project_auto_owner_member()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO spellsource.authoring_project_members (
    project_id, user_sub, project_owner_sub, role, invited_by_sub
  ) VALUES (
    NEW.id, NEW.owner_sub, NEW.owner_sub, 'OWNER', NEW.owner_sub
  )
  ON CONFLICT (project_id, user_sub) DO NOTHING;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS authoring_project_auto_owner_member ON spellsource.authoring_projects;
CREATE TRIGGER authoring_project_auto_owner_member
  AFTER INSERT ON spellsource.authoring_projects
  FOR EACH ROW
  EXECUTE FUNCTION spellsource.trg_authoring_project_auto_owner_member();

-- 3.3 authoring_revisions (immutable append-only DAG)
CREATE TABLE IF NOT EXISTS spellsource.authoring_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects(id) ON DELETE CASCADE,
  parent_revision_id uuid REFERENCES spellsource.authoring_revisions(id) ON DELETE SET NULL,
  merge_parent_revision_id uuid REFERENCES spellsource.authoring_revisions(id) ON DELETE SET NULL,
  revision_number integer NOT NULL CHECK (revision_number >= 0),
  author_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  source text NOT NULL DEFAULT 'USER_EDIT'
    CHECK (source IN ('INIT', 'USER_EDIT', 'CHAT_TOOL', 'BULK_APPLY', 'REVERT', 'IMPORT')),
  summary text NOT NULL DEFAULT '',
  cards_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  encounter_spec jsonb,
  tests_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  validation_status text NOT NULL DEFAULT 'PENDING'
    CHECK (validation_status IN ('PENDING', 'PASSED', 'FAILED')),
  validation_report jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, revision_number)
);
CREATE INDEX IF NOT EXISTS idx_authoring_revisions_project ON spellsource.authoring_revisions(project_id, revision_number DESC);

DO $$
BEGIN
  ALTER TABLE spellsource.authoring_projects
    ADD CONSTRAINT authoring_projects_head_revision_fkey
    FOREIGN KEY (head_revision_id) REFERENCES spellsource.authoring_revisions(id)
    ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 3.4 authoring_bulk_batches
CREATE TABLE IF NOT EXISTS spellsource.authoring_bulk_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects(id) ON DELETE CASCADE,
  base_revision_id uuid NOT NULL REFERENCES spellsource.authoring_revisions(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'STAGED'
    CHECK (status IN ('STAGED', 'RECODING', 'TESTING', 'READY_FOR_REVIEW', 'APPLIED', 'REVERTED')),
  rows_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  applied_revision_id uuid REFERENCES spellsource.authoring_revisions(id) ON DELETE SET NULL,
  reverted_revision_id uuid REFERENCES spellsource.authoring_revisions(id) ON DELETE SET NULL,
  created_by_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_authoring_bulk_batches_project ON spellsource.authoring_bulk_batches(project_id, created_at DESC);

-- 3.5 authoring_game_snapshots
CREATE TABLE IF NOT EXISTS spellsource.authoring_game_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects(id) ON DELETE CASCADE,
  parent_snapshot_id uuid REFERENCES spellsource.authoring_game_snapshots(id) ON DELETE SET NULL,
  pinned_revision_id uuid NOT NULL REFERENCES spellsource.authoring_revisions(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT '',
  cards_manifest_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  trace_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  game_state_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  scenario_spec_json jsonb,
  turn_number integer NOT NULL DEFAULT 1,
  active_player_id integer NOT NULL DEFAULT 0,
  created_by_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_authoring_game_snapshots_project ON spellsource.authoring_game_snapshots(project_id, created_at DESC);

-- 3.6 authoring_live_sessions
CREATE TABLE IF NOT EXISTS spellsource.authoring_live_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects(id) ON DELETE CASCADE,
  origin_snapshot_id uuid REFERENCES spellsource.authoring_game_snapshots(id) ON DELETE SET NULL,
  active_revision_id uuid NOT NULL REFERENCES spellsource.authoring_revisions(id) ON DELETE CASCADE,
  server_game_id bigint REFERENCES spellsource.games(id) ON DELETE SET NULL,
  owner_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  mode text NOT NULL DEFAULT 'BOT'
    CHECK (mode IN ('BOT', 'HOTSEAT_STEERED', 'ROGUE_ENCOUNTER')),
  compatibility_tier text NOT NULL DEFAULT 'FRESH'
    CHECK (compatibility_tier IN ('FRESH', 'PINNED', 'FAST_FORWARD', 'TRANSPLANT')),
  behavioral_diff_summary text,
  controlled_player_mask integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'PAUSED', 'ENDED')),
  latest_trace_json jsonb,
  latest_state_json jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_authoring_live_sessions_project ON spellsource.authoring_live_sessions(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_authoring_live_sessions_game ON spellsource.authoring_live_sessions(server_game_id);

-- 3.7 authoring_chat_threads
CREATE TABLE IF NOT EXISTS spellsource.authoring_chat_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects(id) ON DELETE CASCADE,
  created_by_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'Main Thread',
  active_revision_id uuid REFERENCES spellsource.authoring_revisions(id) ON DELETE SET NULL,
  active_session_id uuid REFERENCES spellsource.authoring_live_sessions(id) ON DELETE SET NULL,
  generation_context_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_authoring_chat_threads_project ON spellsource.authoring_chat_threads(project_id, updated_at DESC);

-- 3.8 authoring_chat_messages
CREATE TABLE IF NOT EXISTS spellsource.authoring_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES spellsource.authoring_chat_threads(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects(id) ON DELETE CASCADE,
  author_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  parts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  produced_revision_id uuid REFERENCES spellsource.authoring_revisions(id) ON DELETE SET NULL,
  model_id text,
  prompt_tokens integer NOT NULL DEFAULT 0,
  completion_tokens integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'COMPLETE'
    CHECK (status IN ('STREAMING', 'COMPLETE', 'ABORTED', 'ERROR')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_authoring_chat_messages_thread ON spellsource.authoring_chat_messages(thread_id, created_at ASC);

-- 3.9 authoring_stream_events (+ pg_notify trigger for multi-replica SSE/GraphQL reconnect recovery)
CREATE TABLE IF NOT EXISTS spellsource.authoring_stream_events (
  id bigserial PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES spellsource.authoring_chat_threads(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES spellsource.authoring_chat_messages(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  chunk_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (message_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_authoring_stream_events_thread_seq ON spellsource.authoring_stream_events(thread_id, id ASC);

CREATE OR REPLACE FUNCTION spellsource.trg_notify_authoring_stream_event()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify(
    'spellsource_authoring_stream_v1',
    json_build_object(
      'id', NEW.id,
      'threadId', NEW.thread_id,
      'projectId', NEW.project_id,
      'messageId', NEW.message_id,
      'seq', NEW.seq
    )::text
  );
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS authoring_stream_events_notify ON spellsource.authoring_stream_events;
CREATE TRIGGER authoring_stream_events_notify
  AFTER INSERT ON spellsource.authoring_stream_events
  FOR EACH ROW
  EXECUTE FUNCTION spellsource.trg_notify_authoring_stream_event();

-- 3.10 authoring_art_assets
CREATE TABLE IF NOT EXISTS spellsource.authoring_art_assets (
  sha256 char(64) PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  project_id uuid NOT NULL REFERENCES spellsource.authoring_projects(id) ON DELETE CASCADE,
  owner_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  s3_key_1x text NOT NULL,
  s3_key_preview_8x text,
  s3_key_raw text,
  s3_key_aseprite text,
  art_w integer NOT NULL CHECK (art_w > 0),
  art_h integer NOT NULL CHECK (art_h > 0),
  scale integer NOT NULL DEFAULT 1 CHECK (scale >= 1),
  model_uri text,
  prompt text,
  seed bigint,
  rank_score real,
  rule_report_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_authoring_art_assets_project ON spellsource.authoring_art_assets(project_id, created_at DESC);

-- 3.11 authoring_usage_ledger
CREATE TABLE IF NOT EXISTS spellsource.authoring_usage_ledger (
  id bigserial PRIMARY KEY,
  user_sub varchar(36) NOT NULL REFERENCES keycloak.user_entity(id) ON DELETE CASCADE,
  project_id uuid REFERENCES spellsource.authoring_projects(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('LLM_TURN', 'SANDBOX_EXEC', 'ART_GEN')),
  model_or_queue text NOT NULL,
  prompt_tokens integer NOT NULL DEFAULT 0,
  completion_tokens integer NOT NULL DEFAULT 0,
  cached_tokens integer NOT NULL DEFAULT 0,
  gpu_images integer NOT NULL DEFAULT 0,
  sandbox_ms integer NOT NULL DEFAULT 0,
  idempotency_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_authoring_usage_ledger_user_time ON spellsource.authoring_usage_ledger(user_sub, created_at DESC);

-- ─── 4. ENABLE + FORCE ROW LEVEL SECURITY & Non-Recursive Policies ───────────

ALTER TABLE spellsource.authoring_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_projects FORCE ROW LEVEL SECURITY;

ALTER TABLE spellsource.authoring_project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_project_members FORCE ROW LEVEL SECURITY;

ALTER TABLE spellsource.authoring_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_revisions FORCE ROW LEVEL SECURITY;

ALTER TABLE spellsource.authoring_bulk_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_bulk_batches FORCE ROW LEVEL SECURITY;

ALTER TABLE spellsource.authoring_game_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_game_snapshots FORCE ROW LEVEL SECURITY;

ALTER TABLE spellsource.authoring_live_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_live_sessions FORCE ROW LEVEL SECURITY;

ALTER TABLE spellsource.authoring_chat_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_chat_threads FORCE ROW LEVEL SECURITY;

ALTER TABLE spellsource.authoring_chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_chat_messages FORCE ROW LEVEL SECURITY;

ALTER TABLE spellsource.authoring_stream_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_stream_events FORCE ROW LEVEL SECURITY;

ALTER TABLE spellsource.authoring_art_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_art_assets FORCE ROW LEVEL SECURITY;

ALTER TABLE spellsource.authoring_usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE spellsource.authoring_usage_ledger FORCE ROW LEVEL SECURITY;

-- 4.1 Policies on authoring_project_members (zero self-reference!)
DROP POLICY IF EXISTS authoring_project_members_select ON spellsource.authoring_project_members;
CREATE POLICY authoring_project_members_select ON spellsource.authoring_project_members
  FOR SELECT
  USING (
    user_sub = (SELECT auth.subject())
    OR project_owner_sub = (SELECT auth.subject())
  );

DROP POLICY IF EXISTS authoring_project_members_insert ON spellsource.authoring_project_members;
CREATE POLICY authoring_project_members_insert ON spellsource.authoring_project_members
  FOR INSERT
  WITH CHECK (
    project_owner_sub = (SELECT auth.subject())
  );

DROP POLICY IF EXISTS authoring_project_members_update ON spellsource.authoring_project_members;
CREATE POLICY authoring_project_members_update ON spellsource.authoring_project_members
  FOR UPDATE
  USING (project_owner_sub = (SELECT auth.subject()))
  WITH CHECK (
    project_owner_sub = (SELECT auth.subject())
  );

DROP POLICY IF EXISTS authoring_project_members_delete ON spellsource.authoring_project_members;
CREATE POLICY authoring_project_members_delete ON spellsource.authoring_project_members
  FOR DELETE
  USING (
    project_owner_sub = (SELECT auth.subject())
    OR user_sub = (SELECT auth.subject())
  );

-- 4.2 Policies on authoring_projects (queries authoring_project_members PK only; zero self-join!)
DROP POLICY IF EXISTS authoring_projects_select ON spellsource.authoring_projects;
CREATE POLICY authoring_projects_select ON spellsource.authoring_projects
  FOR SELECT
  USING (
    owner_sub = (SELECT auth.subject())
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_projects.id
        AND m.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_projects_insert ON spellsource.authoring_projects;
CREATE POLICY authoring_projects_insert ON spellsource.authoring_projects
  FOR INSERT
  WITH CHECK (owner_sub = (SELECT auth.subject()));

DROP POLICY IF EXISTS authoring_projects_update ON spellsource.authoring_projects;
CREATE POLICY authoring_projects_update ON spellsource.authoring_projects
  FOR UPDATE
  USING (
    owner_sub = (SELECT auth.subject())
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_projects.id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  )
  WITH CHECK (
    owner_sub = (SELECT auth.subject())
    OR EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_projects.id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  );

DROP POLICY IF EXISTS authoring_projects_delete ON spellsource.authoring_projects;
CREATE POLICY authoring_projects_delete ON spellsource.authoring_projects
  FOR DELETE
  USING (owner_sub = (SELECT auth.subject()));

-- 4.3 Policies on authoring_revisions (append-only + validation update by members)
DROP POLICY IF EXISTS authoring_revisions_select ON spellsource.authoring_revisions;
CREATE POLICY authoring_revisions_select ON spellsource.authoring_revisions
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_revisions.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_revisions_insert ON spellsource.authoring_revisions;
CREATE POLICY authoring_revisions_insert ON spellsource.authoring_revisions
  FOR INSERT
  WITH CHECK (
    author_sub = (SELECT auth.subject())
    AND EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_revisions.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  );

DROP POLICY IF EXISTS authoring_revisions_update ON spellsource.authoring_revisions;
CREATE POLICY authoring_revisions_update ON spellsource.authoring_revisions
  FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_revisions.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_revisions.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  );

-- 4.4 Policies on authoring_bulk_batches
DROP POLICY IF EXISTS authoring_bulk_batches_select ON spellsource.authoring_bulk_batches;
CREATE POLICY authoring_bulk_batches_select ON spellsource.authoring_bulk_batches
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_bulk_batches.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_bulk_batches_write ON spellsource.authoring_bulk_batches;
CREATE POLICY authoring_bulk_batches_write ON spellsource.authoring_bulk_batches
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_bulk_batches.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_bulk_batches.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  );

-- 4.5 Policies on authoring_game_snapshots
DROP POLICY IF EXISTS authoring_game_snapshots_select ON spellsource.authoring_game_snapshots;
CREATE POLICY authoring_game_snapshots_select ON spellsource.authoring_game_snapshots
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_game_snapshots.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_game_snapshots_write ON spellsource.authoring_game_snapshots;
CREATE POLICY authoring_game_snapshots_write ON spellsource.authoring_game_snapshots
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_game_snapshots.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_game_snapshots.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  );

-- 4.6 Policies on authoring_live_sessions
DROP POLICY IF EXISTS authoring_live_sessions_select ON spellsource.authoring_live_sessions;
CREATE POLICY authoring_live_sessions_select ON spellsource.authoring_live_sessions
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_live_sessions.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_live_sessions_write ON spellsource.authoring_live_sessions;
CREATE POLICY authoring_live_sessions_write ON spellsource.authoring_live_sessions
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_live_sessions.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_live_sessions.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  );

-- 4.7 Policies on authoring_chat_threads
DROP POLICY IF EXISTS authoring_chat_threads_select ON spellsource.authoring_chat_threads;
CREATE POLICY authoring_chat_threads_select ON spellsource.authoring_chat_threads
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_chat_threads.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_chat_threads_write ON spellsource.authoring_chat_threads;
CREATE POLICY authoring_chat_threads_write ON spellsource.authoring_chat_threads
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_chat_threads.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_chat_threads.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  );

-- 4.8 Policies on authoring_chat_messages
DROP POLICY IF EXISTS authoring_chat_messages_select ON spellsource.authoring_chat_messages;
CREATE POLICY authoring_chat_messages_select ON spellsource.authoring_chat_messages
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_chat_messages.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_chat_messages_write ON spellsource.authoring_chat_messages;
CREATE POLICY authoring_chat_messages_write ON spellsource.authoring_chat_messages
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_chat_messages.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_chat_messages.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  );

-- 4.9 Policies on authoring_stream_events
DROP POLICY IF EXISTS authoring_stream_events_select ON spellsource.authoring_stream_events;
CREATE POLICY authoring_stream_events_select ON spellsource.authoring_stream_events
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_stream_events.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_stream_events_write ON spellsource.authoring_stream_events;
CREATE POLICY authoring_stream_events_write ON spellsource.authoring_stream_events
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_stream_events.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_stream_events.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  );

-- 4.10 Policies on authoring_art_assets
DROP POLICY IF EXISTS authoring_art_assets_select ON spellsource.authoring_art_assets;
CREATE POLICY authoring_art_assets_select ON spellsource.authoring_art_assets
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_art_assets.project_id
        AND m.user_sub = (SELECT auth.subject())
    )
  );

DROP POLICY IF EXISTS authoring_art_assets_write ON spellsource.authoring_art_assets;
CREATE POLICY authoring_art_assets_write ON spellsource.authoring_art_assets
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_art_assets.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM spellsource.authoring_project_members m
      WHERE m.project_id = authoring_art_assets.project_id
        AND m.user_sub = (SELECT auth.subject())
        AND m.role IN ('OWNER', 'EDITOR')
    )
  );

-- 4.11 Policies on authoring_usage_ledger
DROP POLICY IF EXISTS authoring_usage_ledger_select ON spellsource.authoring_usage_ledger;
CREATE POLICY authoring_usage_ledger_select ON spellsource.authoring_usage_ledger
  FOR SELECT
  USING (user_sub = (SELECT auth.subject()));

DROP POLICY IF EXISTS authoring_usage_ledger_insert ON spellsource.authoring_usage_ledger;
CREATE POLICY authoring_usage_ledger_insert ON spellsource.authoring_usage_ledger
  FOR INSERT
  WITH CHECK (
    user_sub = (SELECT auth.subject())
    AND (
      project_id IS NULL
      OR EXISTS (
        SELECT 1 FROM spellsource.authoring_project_members m
        WHERE m.project_id = authoring_usage_ledger.project_id
          AND m.user_sub = (SELECT auth.subject())
          AND m.role IN ('OWNER', 'EDITOR')
      )
    )
  );

-- ─── 5. PostGraphile-Exposed Authoring Functions in `spellsource` ────────────

DO $$
BEGIN
  CREATE TYPE spellsource.commit_project_patch_result AS (
    applied boolean,
    auto_merged boolean,
    project_id uuid,
    base_revision_id uuid,
    head_revision_id uuid,
    new_revision_id uuid,
    revision_number integer,
    conflicts_json jsonb
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Internal helper: applies a cards_patch (either an object map of card_key -> entry/null,
-- or an RFC 6902 JSON Patch array) onto an existing cards_map jsonb.
CREATE OR REPLACE FUNCTION spellsource.apply_cards_patch_internal(
  base_cards jsonb,
  cards_patch jsonb
) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
AS $$
DECLARE
  result jsonb := coalesce(base_cards, '{}'::jsonb);
  k text;
  v jsonb;
  existing_entry jsonb;
  merged_entry jsonb;
  op_item jsonb;
  op_name text;
  path_parts text[];
  card_key text;
  sub_field text;
  leaf_field text;
BEGIN
  IF cards_patch IS NULL THEN
    RETURN result;
  END IF;

  IF jsonb_typeof(cards_patch) = 'array' THEN
    FOR op_item IN SELECT value FROM jsonb_array_elements(cards_patch) LOOP
      op_name := coalesce(op_item ->> 'op', 'replace');
      path_parts := string_to_array(trim(leading '/' FROM coalesce(op_item ->> 'path', '')), '/');
      IF cardinality(path_parts) >= 1 AND path_parts[1] = 'cards_map' THEN
        path_parts := path_parts[2:cardinality(path_parts)];
      END IF;
      IF cardinality(path_parts) = 1 AND path_parts[1] <> '' THEN
        card_key := path_parts[1];
        IF op_name = 'remove' OR jsonb_typeof(op_item -> 'value') = 'null' THEN
          result := result - card_key;
        ELSE
          result := jsonb_set(result, ARRAY[card_key], op_item -> 'value', true);
        END IF;
      ELSIF cardinality(path_parts) = 2 THEN
        card_key := path_parts[1];
        sub_field := path_parts[2];
        existing_entry := coalesce(result -> card_key, '{}'::jsonb);
        IF op_name = 'remove' THEN
          existing_entry := existing_entry - sub_field;
        ELSE
          existing_entry := jsonb_set(existing_entry, ARRAY[sub_field], coalesce(op_item -> 'value', 'null'::jsonb), true);
        END IF;
        result := jsonb_set(result, ARRAY[card_key], existing_entry, true);
      ELSIF cardinality(path_parts) >= 3 THEN
        card_key := path_parts[1];
        sub_field := path_parts[2];
        leaf_field := path_parts[3];
        existing_entry := coalesce(result -> card_key, '{}'::jsonb);
        IF jsonb_typeof(existing_entry -> sub_field) IS DISTINCT FROM 'object' THEN
          existing_entry := jsonb_set(existing_entry, ARRAY[sub_field], '{}'::jsonb, true);
        END IF;
        IF op_name = 'remove' THEN
          existing_entry := jsonb_set(existing_entry, ARRAY[sub_field], (existing_entry -> sub_field) - leaf_field, true);
        ELSE
          existing_entry := jsonb_set(existing_entry, ARRAY[sub_field, leaf_field], coalesce(op_item -> 'value', 'null'::jsonb), true);
        END IF;
        result := jsonb_set(result, ARRAY[card_key], existing_entry, true);
      END IF;
    END LOOP;
    RETURN result;
  END IF;

  IF jsonb_typeof(cards_patch) = 'object' THEN
    FOR k, v IN SELECT key, value FROM jsonb_each(cards_patch) LOOP
      IF jsonb_typeof(v) = 'null' OR coalesce((v ->> '__delete')::boolean, false) THEN
        result := result - k;
      ELSE
        existing_entry := result -> k;
        IF existing_entry IS NULL OR jsonb_typeof(existing_entry) <> 'object' OR jsonb_typeof(v) <> 'object' THEN
          result := jsonb_set(result, ARRAY[k], v, true);
        ELSE
          merged_entry := existing_entry || v;
          IF jsonb_typeof(existing_entry -> 'cardDesc') = 'object' AND jsonb_typeof(v -> 'cardDesc') = 'object' THEN
            merged_entry := jsonb_set(merged_entry, '{cardDesc}', (existing_entry -> 'cardDesc') || (v -> 'cardDesc'), true);
          END IF;
          result := jsonb_set(result, ARRAY[k], merged_entry, true);
        END IF;
      END IF;
    END LOOP;
  END IF;

  RETURN result;
END
$$;

-- 5.1 create_authoring_project
CREATE OR REPLACE FUNCTION spellsource.create_authoring_project(
  title text,
  scope text DEFAULT 'SINGLE_CARD',
  slug text DEFAULT NULL,
  initial_cards_map jsonb DEFAULT NULL,
  encounter_spec jsonb DEFAULT NULL
) RETURNS spellsource.authoring_projects
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER
AS $$
DECLARE
  v_sub text := auth.subject();
  v_slug text;
  v_project spellsource.authoring_projects;
  v_rev_id uuid;
BEGIN
  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;

  v_slug := coalesce(
    nullif(btrim(slug), ''),
    coalesce(nullif(trim(both '-' FROM regexp_replace(lower(btrim(title)), '[^a-z0-9]+', '-', 'g')), ''), 'project')
      || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)
  );

  INSERT INTO spellsource.authoring_projects (owner_sub, slug, title, scope)
  VALUES (v_sub, v_slug, btrim(title), coalesce(nullif(btrim(scope), ''), 'SINGLE_CARD'))
  RETURNING * INTO v_project;

  INSERT INTO spellsource.authoring_revisions (
    project_id, parent_revision_id, revision_number, author_sub, source, summary,
    cards_map, encounter_spec, tests_map, validation_status
  ) VALUES (
    v_project.id, NULL, 0, v_sub, 'INIT', 'Initial revision',
    coalesce(initial_cards_map, '{}'::jsonb), encounter_spec, '{}'::jsonb, 'PASSED'
  )
  RETURNING id INTO v_rev_id;

  UPDATE spellsource.authoring_projects
     SET head_revision_id = v_rev_id,
         updated_at = clock_timestamp()
   WHERE id = v_project.id
  RETURNING * INTO v_project;

  INSERT INTO spellsource.authoring_chat_threads (
    project_id, created_by_sub, title, active_revision_id
  ) VALUES (
    v_project.id, v_sub, 'Main Thread', v_rev_id
  );

  RETURN v_project;
END
$$;

-- 5.2 commit_project_patch (Optimistic CAS + 3-way (card_key, top_level_field) auto-merge)
CREATE OR REPLACE FUNCTION spellsource.commit_project_patch(
  project_id uuid,
  expected_base_revision_id uuid,
  cards_patch jsonb,
  encounter_patch jsonb DEFAULT NULL,
  tests_patch jsonb DEFAULT NULL,
  summary text DEFAULT '',
  source text DEFAULT 'USER_EDIT'
) RETURNS spellsource.commit_project_patch_result
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER
AS $$
DECLARE
  v_sub text := auth.subject();
  v_project spellsource.authoring_projects;
  v_base spellsource.authoring_revisions;
  v_head spellsource.authoring_revisions;
  v_proposed_cards jsonb;
  v_proposed_encounter jsonb;
  v_proposed_tests jsonb;
  v_merged_cards jsonb;
  v_merged_encounter jsonb;
  v_merged_tests jsonb;
  v_conflicts jsonb := '[]'::jsonb;
  v_new_rev spellsource.authoring_revisions;
  v_card_key text;
  b_entry jsonb;
  h_entry jsonb;
  p_entry jsonb;
  m_entry jsonb;
  b_desc jsonb;
  h_desc jsonb;
  p_desc jsonb;
  m_desc jsonb;
  v_field text;
  b_val jsonb;
  h_val jsonb;
  p_val jsonb;
BEGIN
  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;

  SELECT * INTO v_project
    FROM spellsource.authoring_projects p
   WHERE p.id = commit_project_patch.project_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'project not found or access denied';
  END IF;

  SELECT * INTO v_head
    FROM spellsource.authoring_revisions r
   WHERE r.id = v_project.head_revision_id
     AND r.project_id = v_project.id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'project head revision missing';
  END IF;

  SELECT * INTO v_base
    FROM spellsource.authoring_revisions r
   WHERE r.id = coalesce(expected_base_revision_id, v_head.id)
     AND r.project_id = v_project.id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'expected base revision % not found in project', expected_base_revision_id;
  END IF;

  v_proposed_cards := spellsource.apply_cards_patch_internal(v_base.cards_map, cards_patch);
  v_proposed_encounter := CASE
    WHEN encounter_patch IS NULL THEN v_base.encounter_spec
    WHEN jsonb_typeof(v_base.encounter_spec) = 'object' AND jsonb_typeof(encounter_patch) = 'object'
      THEN v_base.encounter_spec || encounter_patch
    ELSE encounter_patch
  END;
  v_proposed_tests := CASE
    WHEN tests_patch IS NULL THEN v_base.tests_map
    ELSE coalesce(v_base.tests_map, '{}'::jsonb) || tests_patch
  END;

  -- Fast-path CAS match: head has not moved since expected_base_revision_id
  IF v_head.id = v_base.id THEN
    INSERT INTO spellsource.authoring_revisions (
      project_id, parent_revision_id, revision_number, author_sub, source, summary,
      cards_map, encounter_spec, tests_map, validation_status
    ) VALUES (
      v_project.id, v_head.id, v_head.revision_number + 1, v_sub,
      coalesce(nullif(btrim(source), ''), 'USER_EDIT'),
      coalesce(summary, ''),
      v_proposed_cards, v_proposed_encounter, v_proposed_tests, 'PENDING'
    )
    RETURNING * INTO v_new_rev;

    UPDATE spellsource.authoring_projects
       SET head_revision_id = v_new_rev.id,
           updated_at = clock_timestamp()
     WHERE id = v_project.id;

    PERFORM pg_notify(
      'spellsource_authoring_revision_v1',
      json_build_object(
        'projectId', v_project.id,
        'revisionId', v_new_rev.id,
        'revisionNumber', v_new_rev.revision_number,
        'autoMerged', false
      )::text
    );

    RETURN (
      true, false, v_project.id, v_base.id, v_new_rev.id, v_new_rev.id,
      v_new_rev.revision_number, '[]'::jsonb
    )::spellsource.commit_project_patch_result;
  END IF;

  -- 3-Way (card_key, top_level_field) Merge between v_base -> v_head and v_base -> v_proposed
  v_merged_cards := v_head.cards_map;

  FOR v_card_key IN
    SELECT DISTINCT key FROM (
      SELECT jsonb_object_keys(coalesce(v_base.cards_map, '{}'::jsonb)) AS key
      UNION
      SELECT jsonb_object_keys(coalesce(v_head.cards_map, '{}'::jsonb)) AS key
      UNION
      SELECT jsonb_object_keys(coalesce(v_proposed_cards, '{}'::jsonb)) AS key
    ) all_keys
  LOOP
    b_entry := v_base.cards_map -> v_card_key;
    h_entry := v_head.cards_map -> v_card_key;
    p_entry := v_proposed_cards -> v_card_key;

    IF p_entry IS NOT DISTINCT FROM b_entry THEN
      -- Incoming did not touch this card; keep head
      CONTINUE;
    ELSIF h_entry IS NOT DISTINCT FROM b_entry THEN
      -- Head did not touch this card; apply incoming cleanly
      IF p_entry IS NULL THEN
        v_merged_cards := v_merged_cards - v_card_key;
      ELSE
        v_merged_cards := jsonb_set(v_merged_cards, ARRAY[v_card_key], p_entry, true);
      END IF;
      CONTINUE;
    ELSIF h_entry IS NOT DISTINCT FROM p_entry THEN
      -- Both made identical change
      CONTINUE;
    END IF;

    -- Both head and incoming modified v_card_key relative to base.
    -- Check delete vs modify collision first:
    IF h_entry IS NULL OR p_entry IS NULL
       OR jsonb_typeof(h_entry) <> 'object' OR jsonb_typeof(p_entry) <> 'object' THEN
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
        'cardKey', v_card_key,
        'field', '__deleted__',
        'path', '/cards_map/' || v_card_key,
        'baseCardDesc', CASE WHEN b_entry IS NOT NULL THEN b_entry -> 'cardDesc' ELSE NULL END,
        'headCardDesc', CASE WHEN h_entry IS NOT NULL THEN h_entry -> 'cardDesc' ELSE NULL END,
        'proposedCardDesc', CASE WHEN p_entry IS NOT NULL THEN p_entry -> 'cardDesc' ELSE NULL END
      ));
      CONTINUE;
    END IF;

    m_entry := h_entry;

    -- Compare non-cardDesc top-level metadata fields on the card entry (artHash, asepriteUri, blocklyWorkspace, etc.)
    FOR v_field IN
      SELECT DISTINCT key FROM (
        SELECT jsonb_object_keys(coalesce(b_entry, '{}'::jsonb) - 'cardDesc') AS key
        UNION
        SELECT jsonb_object_keys(coalesce(h_entry, '{}'::jsonb) - 'cardDesc') AS key
        UNION
        SELECT jsonb_object_keys(coalesce(p_entry, '{}'::jsonb) - 'cardDesc') AS key
      ) entry_keys
    LOOP
      b_val := CASE WHEN b_entry IS NOT NULL THEN b_entry -> v_field ELSE NULL END;
      h_val := h_entry -> v_field;
      p_val := p_entry -> v_field;

      IF p_val IS DISTINCT FROM b_val THEN
        IF h_val IS NOT DISTINCT FROM b_val OR h_val IS NOT DISTINCT FROM p_val THEN
          IF p_val IS NULL THEN
            m_entry := m_entry - v_field;
          ELSE
            m_entry := jsonb_set(m_entry, ARRAY[v_field], p_val, true);
          END IF;
        ELSE
          v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
            'cardKey', v_card_key,
            'field', v_field,
            'path', '/cards_map/' || v_card_key || '/' || v_field,
            'baseValue', b_val,
            'headValue', h_val,
            'proposedValue', p_val,
            'baseCardDesc', CASE WHEN b_entry IS NOT NULL THEN b_entry -> 'cardDesc' ELSE NULL END,
            'headCardDesc', h_entry -> 'cardDesc',
            'proposedCardDesc', p_entry -> 'cardDesc'
          ));
        END IF;
      END IF;
    END LOOP;

    -- Compare top-level fields inside cardDesc
    b_desc := CASE WHEN b_entry IS NOT NULL AND jsonb_typeof(b_entry -> 'cardDesc') = 'object'
                   THEN b_entry -> 'cardDesc' ELSE '{}'::jsonb END;
    h_desc := CASE WHEN jsonb_typeof(h_entry -> 'cardDesc') = 'object'
                   THEN h_entry -> 'cardDesc' ELSE '{}'::jsonb END;
    p_desc := CASE WHEN jsonb_typeof(p_entry -> 'cardDesc') = 'object'
                   THEN p_entry -> 'cardDesc' ELSE '{}'::jsonb END;
    m_desc := h_desc;

    FOR v_field IN
      SELECT DISTINCT key FROM (
        SELECT jsonb_object_keys(b_desc) AS key
        UNION
        SELECT jsonb_object_keys(h_desc) AS key
        UNION
        SELECT jsonb_object_keys(p_desc) AS key
      ) desc_keys
    LOOP
      b_val := b_desc -> v_field;
      h_val := h_desc -> v_field;
      p_val := p_desc -> v_field;

      IF p_val IS DISTINCT FROM b_val THEN
        IF h_val IS NOT DISTINCT FROM b_val OR h_val IS NOT DISTINCT FROM p_val THEN
          IF p_val IS NULL THEN
            m_desc := m_desc - v_field;
          ELSE
            m_desc := jsonb_set(m_desc, ARRAY[v_field], p_val, true);
          END IF;
        ELSE
          v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
            'cardKey', v_card_key,
            'field', 'cardDesc.' || v_field,
            'path', '/cards_map/' || v_card_key || '/cardDesc/' || v_field,
            'baseValue', b_val,
            'headValue', h_val,
            'proposedValue', p_val,
            'baseCardDesc', b_desc,
            'headCardDesc', h_desc,
            'proposedCardDesc', p_desc
          ));
        END IF;
      END IF;
    END LOOP;

    IF (h_entry ? 'cardDesc') OR (p_entry ? 'cardDesc') THEN
      m_entry := jsonb_set(m_entry, '{cardDesc}', m_desc, true);
    END IF;
    v_merged_cards := jsonb_set(v_merged_cards, ARRAY[v_card_key], m_entry, true);
  END LOOP;

  -- 3-way merge encounter_spec
  v_merged_encounter := v_head.encounter_spec;
  IF v_proposed_encounter IS DISTINCT FROM v_base.encounter_spec THEN
    IF v_head.encounter_spec IS NOT DISTINCT FROM v_base.encounter_spec
       OR v_head.encounter_spec IS NOT DISTINCT FROM v_proposed_encounter THEN
      v_merged_encounter := v_proposed_encounter;
    ELSE
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
        'cardKey', '__encounter__',
        'field', 'encounter_spec',
        'path', '/encounter_spec',
        'baseValue', v_base.encounter_spec,
        'headValue', v_head.encounter_spec,
        'proposedValue', v_proposed_encounter
      ));
    END IF;
  END IF;

  -- 3-way merge tests_map by test key
  v_merged_tests := coalesce(v_head.tests_map, '{}'::jsonb);
  FOR v_field IN
    SELECT DISTINCT key FROM (
      SELECT jsonb_object_keys(coalesce(v_base.tests_map, '{}'::jsonb)) AS key
      UNION
      SELECT jsonb_object_keys(coalesce(v_head.tests_map, '{}'::jsonb)) AS key
      UNION
      SELECT jsonb_object_keys(coalesce(v_proposed_tests, '{}'::jsonb)) AS key
    ) test_keys
  LOOP
    b_val := coalesce(v_base.tests_map, '{}'::jsonb) -> v_field;
    h_val := coalesce(v_head.tests_map, '{}'::jsonb) -> v_field;
    p_val := coalesce(v_proposed_tests, '{}'::jsonb) -> v_field;
    IF p_val IS DISTINCT FROM b_val THEN
      IF h_val IS NOT DISTINCT FROM b_val OR h_val IS NOT DISTINCT FROM p_val THEN
        IF p_val IS NULL THEN
          v_merged_tests := v_merged_tests - v_field;
        ELSE
          v_merged_tests := jsonb_set(v_merged_tests, ARRAY[v_field], p_val, true);
        END IF;
      ELSE
        v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
          'cardKey', '__tests__',
          'field', v_field,
          'path', '/tests_map/' || v_field,
          'baseValue', b_val,
          'headValue', h_val,
          'proposedValue', p_val
        ));
      END IF;
    END IF;
  END LOOP;

  -- If overlapping fields collided, reject overwrite and return structured conflicts
  IF jsonb_array_length(v_conflicts) > 0 THEN
    RETURN (
      false, false, v_project.id, v_base.id, v_head.id, NULL::uuid,
      v_head.revision_number, v_conflicts
    )::spellsource.commit_project_patch_result;
  END IF;

  -- Disjoint edits: auto-merge onto HEAD
  INSERT INTO spellsource.authoring_revisions (
    project_id, parent_revision_id, merge_parent_revision_id, revision_number,
    author_sub, source, summary, cards_map, encounter_spec, tests_map, validation_status
  ) VALUES (
    v_project.id, v_head.id, v_base.id, v_head.revision_number + 1,
    v_sub, coalesce(nullif(btrim(source), ''), 'USER_EDIT'),
    coalesce(summary, ''),
    v_merged_cards, v_merged_encounter, v_merged_tests, 'PENDING'
  )
  RETURNING * INTO v_new_rev;

  UPDATE spellsource.authoring_projects
     SET head_revision_id = v_new_rev.id,
         updated_at = clock_timestamp()
   WHERE id = v_project.id;

  PERFORM pg_notify(
    'spellsource_authoring_revision_v1',
    json_build_object(
      'projectId', v_project.id,
      'revisionId', v_new_rev.id,
      'revisionNumber', v_new_rev.revision_number,
      'autoMerged', true
    )::text
  );

  RETURN (
    true, true, v_project.id, v_base.id, v_new_rev.id, v_new_rev.id,
    v_new_rev.revision_number, '[]'::jsonb
  )::spellsource.commit_project_patch_result;
END
$$;

-- 5.3 create_bulk_recode_batch
CREATE OR REPLACE FUNCTION spellsource.create_bulk_recode_batch(
  project_id uuid,
  base_revision_id uuid,
  rows_json jsonb
) RETURNS spellsource.authoring_bulk_batches
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER
AS $$
DECLARE
  v_sub text := auth.subject();
  v_batch spellsource.authoring_bulk_batches;
BEGIN
  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;
  IF jsonb_typeof(rows_json) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'rows_json must be a JSON array';
  END IF;

  INSERT INTO spellsource.authoring_bulk_batches (
    project_id, base_revision_id, status, rows_json, created_by_sub
  ) VALUES (
    create_bulk_recode_batch.project_id,
    create_bulk_recode_batch.base_revision_id,
    'RECODING',
    create_bulk_recode_batch.rows_json,
    v_sub
  )
  RETURNING * INTO v_batch;

  PERFORM pg_notify(
    'spellsource_authoring_batch_v1',
    json_build_object('batchId', v_batch.id, 'projectId', v_batch.project_id, 'status', v_batch.status)::text
  );
  RETURN v_batch;
END
$$;

-- 5.4 update_bulk_recode_batch
CREATE OR REPLACE FUNCTION spellsource.update_bulk_recode_batch(
  batch_id uuid,
  status text,
  rows_json jsonb DEFAULT NULL,
  applied_revision_id uuid DEFAULT NULL
) RETURNS spellsource.authoring_bulk_batches
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER
AS $$
DECLARE
  v_sub text := auth.subject();
  v_batch spellsource.authoring_bulk_batches;
BEGIN
  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;

  UPDATE spellsource.authoring_bulk_batches b
     SET status = update_bulk_recode_batch.status,
         rows_json = coalesce(update_bulk_recode_batch.rows_json, b.rows_json),
         applied_revision_id = coalesce(update_bulk_recode_batch.applied_revision_id, b.applied_revision_id),
         updated_at = clock_timestamp()
   WHERE b.id = update_bulk_recode_batch.batch_id
  RETURNING * INTO v_batch;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bulk batch not found or access denied';
  END IF;

  PERFORM pg_notify(
    'spellsource_authoring_batch_v1',
    json_build_object('batchId', v_batch.id, 'projectId', v_batch.project_id, 'status', v_batch.status)::text
  );
  RETURN v_batch;
END
$$;

-- 5.5 apply_bulk_recode_batch
CREATE OR REPLACE FUNCTION spellsource.apply_bulk_recode_batch(
  batch_id uuid,
  selected_card_keys text[] DEFAULT NULL,
  summary text DEFAULT 'Apply bulk recode batch'
) RETURNS spellsource.authoring_bulk_batches
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER
AS $$
DECLARE
  v_sub text := auth.subject();
  v_batch spellsource.authoring_bulk_batches;
  v_row jsonb;
  v_card_key text;
  v_proposed_desc jsonb;
  v_cards_patch jsonb := '{}'::jsonb;
  v_commit spellsource.commit_project_patch_result;
BEGIN
  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;

  SELECT * INTO v_batch
    FROM spellsource.authoring_bulk_batches b
   WHERE b.id = apply_bulk_recode_batch.batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bulk batch not found or access denied';
  END IF;
  IF v_batch.status = 'APPLIED' THEN
    RETURN v_batch;
  END IF;

  FOR v_row IN SELECT value FROM jsonb_array_elements(v_batch.rows_json) LOOP
    v_card_key := coalesce(v_row ->> 'cardKey', v_row ->> 'card_key');
    IF v_card_key IS NULL OR v_card_key = '' THEN
      CONTINUE;
    END IF;
    IF selected_card_keys IS NOT NULL AND NOT (v_card_key = ANY(selected_card_keys)) THEN
      CONTINUE;
    END IF;
    IF selected_card_keys IS NULL AND coalesce((v_row ->> 'approved')::boolean, true) = false THEN
      CONTINUE;
    END IF;

    v_proposed_desc := coalesce(v_row -> 'proposedCardDesc', v_row -> 'cardDesc');
    IF v_proposed_desc IS NOT NULL AND jsonb_typeof(v_proposed_desc) = 'object' THEN
      v_cards_patch := jsonb_set(
        v_cards_patch,
        ARRAY[v_card_key],
        jsonb_build_object('cardDesc', v_proposed_desc, 'dirtyDescriptionOnly', false),
        true
      );
    END IF;
  END LOOP;

  v_commit := spellsource.commit_project_patch(
    v_batch.project_id,
    v_batch.base_revision_id,
    v_cards_patch,
    NULL,
    NULL,
    coalesce(summary, 'Apply bulk recode batch'),
    'BULK_APPLY'
  );

  IF NOT v_commit.applied THEN
    RAISE EXCEPTION 'bulk apply conflict: %', v_commit.conflicts_json::text;
  END IF;

  UPDATE spellsource.authoring_bulk_batches b
     SET status = 'APPLIED',
         applied_revision_id = v_commit.new_revision_id,
         updated_at = clock_timestamp()
   WHERE b.id = v_batch.id
  RETURNING * INTO v_batch;

  PERFORM pg_notify(
    'spellsource_authoring_batch_v1',
    json_build_object('batchId', v_batch.id, 'projectId', v_batch.project_id, 'status', v_batch.status)::text
  );
  RETURN v_batch;
END
$$;

-- 5.6 revert_bulk_recode_batch
CREATE OR REPLACE FUNCTION spellsource.revert_bulk_recode_batch(
  batch_id uuid,
  summary text DEFAULT 'Revert bulk recode batch'
) RETURNS spellsource.authoring_bulk_batches
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER
AS $$
DECLARE
  v_sub text := auth.subject();
  v_batch spellsource.authoring_bulk_batches;
  v_project spellsource.authoring_projects;
  v_base_rev spellsource.authoring_revisions;
  v_row jsonb;
  v_card_key text;
  v_restore_patch jsonb := '[]'::jsonb;
  v_commit spellsource.commit_project_patch_result;
BEGIN
  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;

  SELECT * INTO v_batch
    FROM spellsource.authoring_bulk_batches b
   WHERE b.id = revert_bulk_recode_batch.batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bulk batch not found or access denied';
  END IF;

  IF v_batch.status = 'REVERTED' THEN
    RETURN v_batch;
  END IF;

  IF v_batch.applied_revision_id IS NULL THEN
    UPDATE spellsource.authoring_bulk_batches b
       SET status = 'REVERTED',
           updated_at = clock_timestamp()
     WHERE b.id = v_batch.id
    RETURNING * INTO v_batch;
    RETURN v_batch;
  END IF;

  SELECT * INTO v_project FROM spellsource.authoring_projects p WHERE p.id = v_batch.project_id;
  SELECT * INTO v_base_rev FROM spellsource.authoring_revisions r WHERE r.id = v_batch.base_revision_id;

  FOR v_row IN SELECT value FROM jsonb_array_elements(v_batch.rows_json) LOOP
    v_card_key := coalesce(v_row ->> 'cardKey', v_row ->> 'card_key');
    IF v_card_key IS NULL OR v_card_key = '' THEN
      CONTINUE;
    END IF;
    IF v_base_rev.cards_map ? v_card_key THEN
      v_restore_patch := v_restore_patch || jsonb_build_array(
        jsonb_build_object(
          'op', 'replace',
          'path', '/cards_map/' || v_card_key,
          'value', v_base_rev.cards_map -> v_card_key
        )
      );
    ELSE
      v_restore_patch := v_restore_patch || jsonb_build_array(
        jsonb_build_object(
          'op', 'remove',
          'path', '/cards_map/' || v_card_key
        )
      );
    END IF;
  END LOOP;

  v_commit := spellsource.commit_project_patch(
    v_batch.project_id,
    v_project.head_revision_id,
    v_restore_patch,
    NULL,
    NULL,
    coalesce(summary, 'Revert bulk recode batch'),
    'REVERT'
  );

  IF NOT v_commit.applied THEN
    RAISE EXCEPTION 'revert conflict: %', v_commit.conflicts_json::text;
  END IF;

  UPDATE spellsource.authoring_bulk_batches b
     SET status = 'REVERTED',
         reverted_revision_id = v_commit.new_revision_id,
         updated_at = clock_timestamp()
   WHERE b.id = v_batch.id
  RETURNING * INTO v_batch;

  PERFORM pg_notify(
    'spellsource_authoring_batch_v1',
    json_build_object('batchId', v_batch.id, 'projectId', v_batch.project_id, 'status', v_batch.status)::text
  );
  RETURN v_batch;
END
$$;

-- 5.7 append_authoring_chat_message
CREATE OR REPLACE FUNCTION spellsource.append_authoring_chat_message(
  thread_id uuid,
  role text,
  parts_json jsonb,
  status text DEFAULT 'COMPLETE',
  model_id text DEFAULT NULL,
  message_id uuid DEFAULT NULL
) RETURNS spellsource.authoring_chat_messages
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER
AS $$
DECLARE
  v_sub text := auth.subject();
  v_thread spellsource.authoring_chat_threads;
  v_sanitized_parts jsonb;
  v_msg spellsource.authoring_chat_messages;
BEGIN
  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;

  SELECT * INTO v_thread
    FROM spellsource.authoring_chat_threads t
   WHERE t.id = append_authoring_chat_message.thread_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'chat thread not found or access denied';
  END IF;

  v_sanitized_parts := replace(coalesce(parts_json, '[]'::jsonb)::text, '\u0000', '')::jsonb;

  INSERT INTO spellsource.authoring_chat_messages (
    id, thread_id, project_id, author_sub, role, parts_json, model_id, status
  ) VALUES (
    coalesce(message_id, gen_random_uuid()),
    v_thread.id,
    v_thread.project_id,
    v_sub,
    lower(btrim(append_authoring_chat_message.role)),
    v_sanitized_parts,
    append_authoring_chat_message.model_id,
    coalesce(nullif(btrim(append_authoring_chat_message.status), ''), 'COMPLETE')
  )
  RETURNING * INTO v_msg;

  UPDATE spellsource.authoring_chat_threads
     SET updated_at = clock_timestamp()
   WHERE id = v_thread.id;

  RETURN v_msg;
END
$$;

-- 5.8 finalize_authoring_chat_message
CREATE OR REPLACE FUNCTION spellsource.finalize_authoring_chat_message(
  message_id uuid,
  parts_json jsonb,
  status text DEFAULT 'COMPLETE',
  produced_revision_id uuid DEFAULT NULL,
  prompt_tokens integer DEFAULT 0,
  completion_tokens integer DEFAULT 0
) RETURNS spellsource.authoring_chat_messages
  LANGUAGE plpgsql VOLATILE SECURITY INVOKER
AS $$
DECLARE
  v_sub text := auth.subject();
  v_sanitized_parts jsonb;
  v_msg spellsource.authoring_chat_messages;
  v_next_seq integer;
BEGIN
  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;

  v_sanitized_parts := replace(coalesce(parts_json, '[]'::jsonb)::text, '\u0000', '')::jsonb;

  UPDATE spellsource.authoring_chat_messages m
     SET parts_json = v_sanitized_parts,
         status = coalesce(nullif(btrim(finalize_authoring_chat_message.status), ''), 'COMPLETE'),
         produced_revision_id = coalesce(finalize_authoring_chat_message.produced_revision_id, m.produced_revision_id),
         prompt_tokens = coalesce(finalize_authoring_chat_message.prompt_tokens, m.prompt_tokens),
         completion_tokens = coalesce(finalize_authoring_chat_message.completion_tokens, m.completion_tokens),
         updated_at = clock_timestamp()
   WHERE m.id = finalize_authoring_chat_message.message_id
  RETURNING * INTO v_msg;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'chat message not found or access denied';
  END IF;

  UPDATE spellsource.authoring_chat_threads t
     SET active_revision_id = coalesce(finalize_authoring_chat_message.produced_revision_id, t.active_revision_id),
         updated_at = clock_timestamp()
   WHERE t.id = v_msg.thread_id;

  SELECT coalesce(max(e.seq), 0) + 1 INTO v_next_seq
    FROM spellsource.authoring_stream_events e
   WHERE e.message_id = v_msg.id;

  INSERT INTO spellsource.authoring_stream_events (
    thread_id, project_id, message_id, seq, chunk_json
  ) VALUES (
    v_msg.thread_id,
    v_msg.project_id,
    v_msg.id,
    v_next_seq,
    jsonb_build_object(
      'type', 'finish',
      'status', v_msg.status,
      'producedRevisionId', v_msg.produced_revision_id
    )
  );

  RETURN v_msg;
END
$$;

-- Hide internal helper functions from PostGraphile schema generation
COMMENT ON FUNCTION spellsource.trg_authoring_project_auto_owner_member() IS E'@omit';
COMMENT ON FUNCTION spellsource.trg_notify_authoring_stream_event() IS E'@omit';
COMMENT ON FUNCTION spellsource.apply_cards_patch_internal(jsonb, jsonb) IS E'@omit';

-- ─── 6. Privileges for `website`, `spellsource_authoring_app`, and `admin` ───

GRANT USAGE ON SCHEMA spellsource TO website, spellsource_authoring_app, admin;

-- Allow spellsource_authoring_app to read/write existing PostGraphile-exposed tables
-- alongside website so PG_AUTHORING_ROLE can be switched seamlessly without breaking
-- existing card-editor/deck queries.
GRANT SELECT, INSERT, UPDATE ON spellsource.cards TO spellsource_authoring_app;
GRANT SELECT, INSERT, UPDATE ON spellsource.decks TO spellsource_authoring_app;
GRANT SELECT ON spellsource.deck_shares TO spellsource_authoring_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON spellsource.cards_in_deck TO spellsource_authoring_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON spellsource.published_cards TO spellsource_authoring_app;
GRANT SELECT ON spellsource.classes TO spellsource_authoring_app;
GRANT SELECT ON spellsource.collection_cards TO spellsource_authoring_app;
GRANT SELECT, INSERT, UPDATE ON spellsource.generated_art TO spellsource_authoring_app;

-- Update legacy policies on cards/decks/published_cards/generated_art so they accept
-- `spellsource_authoring_app` as well as `website` via verified `auth.subject()`.
DROP POLICY IF EXISTS authoring_app_view_cards ON spellsource.cards;
CREATE POLICY authoring_app_view_cards ON spellsource.cards
  FOR SELECT TO spellsource_authoring_app
  USING (created_by = (SELECT auth.subject()) OR is_published);

DROP POLICY IF EXISTS authoring_app_insert_cards ON spellsource.cards;
CREATE POLICY authoring_app_insert_cards ON spellsource.cards
  FOR INSERT TO spellsource_authoring_app
  WITH CHECK (created_by = (SELECT auth.subject()) AND starts_with(id, (SELECT auth.subject())));

DROP POLICY IF EXISTS authoring_app_update_cards ON spellsource.cards;
CREATE POLICY authoring_app_update_cards ON spellsource.cards
  FOR UPDATE TO spellsource_authoring_app
  USING (created_by = (SELECT auth.subject()) AND starts_with(id, (SELECT auth.subject())))
  WITH CHECK (created_by = (SELECT auth.subject()) AND starts_with(id, (SELECT auth.subject())));

-- Authoring workspace table grants (matched across `website` and `spellsource_authoring_app`
-- so `R__Postgraphile_Omit.sql` exposes full GraphQL queries/mutations)
GRANT SELECT, INSERT, UPDATE, DELETE ON
  spellsource.authoring_projects,
  spellsource.authoring_project_members,
  spellsource.authoring_bulk_batches,
  spellsource.authoring_game_snapshots,
  spellsource.authoring_live_sessions,
  spellsource.authoring_chat_threads,
  spellsource.authoring_chat_messages,
  spellsource.authoring_stream_events,
  spellsource.authoring_art_assets
TO website, spellsource_authoring_app, admin;

-- Revisions are immutable (no DELETE grant -> PostGraphile omits deleteAuthoringRevision)
GRANT SELECT, INSERT, UPDATE ON spellsource.authoring_revisions TO website, spellsource_authoring_app, admin;

-- Usage ledger is append-only (SELECT + INSERT)
GRANT SELECT, INSERT ON spellsource.authoring_usage_ledger TO website, spellsource_authoring_app, admin;

GRANT USAGE, SELECT ON SEQUENCE
  spellsource.authoring_stream_events_id_seq,
  spellsource.authoring_usage_ledger_id_seq
TO website, spellsource_authoring_app, admin;

-- Grant EXECUTE on PostGraphile-exposed authoring functions
-- Internal helper used by SECURITY INVOKER commit_project_patch (omitted from PostGraphile schema)
COMMENT ON FUNCTION spellsource.create_authoring_project(text, text, text, jsonb, jsonb) IS E'@name initializeAuthoringProject';
COMMENT ON FUNCTION spellsource.apply_cards_patch_internal(jsonb, jsonb) IS '@omit';
COMMENT ON FUNCTION spellsource.trg_authoring_project_auto_owner_member() IS '@omit';
COMMENT ON FUNCTION spellsource.trg_notify_authoring_stream_event() IS '@omit';

GRANT EXECUTE ON FUNCTION
  spellsource.apply_cards_patch_internal(jsonb, jsonb),
  spellsource.create_authoring_project(text, text, text, jsonb, jsonb),
  spellsource.commit_project_patch(uuid, uuid, jsonb, jsonb, jsonb, text, text),
  spellsource.create_bulk_recode_batch(uuid, uuid, jsonb),
  spellsource.update_bulk_recode_batch(uuid, text, jsonb, uuid),
  spellsource.apply_bulk_recode_batch(uuid, text[], text),
  spellsource.revert_bulk_recode_batch(uuid, text),
  spellsource.append_authoring_chat_message(uuid, text, jsonb, text, text, uuid),
  spellsource.finalize_authoring_chat_message(uuid, jsonb, text, uuid, integer, integer)
TO website, spellsource_authoring_app, admin;

-- Ensure legacy PostGraphile functions remain executable by spellsource_authoring_app
GRANT EXECUTE ON FUNCTION
  spellsource.can_see_deck(text, spellsource.decks),
  spellsource.get_user_id(),
  spellsource.get_classes(),
  spellsource.get_collection_cards(),
  spellsource.card_message(spellsource.cards, spellsource.classes),
  spellsource.publish_card(text),
  spellsource.save_card(text, jsonb, jsonb),
  spellsource.set_cards_in_deck(text, text[]),
  spellsource.create_deck_with_cards(text, text, text, text[]),
  spellsource.save_generated_art(text, text[], jsonb),
  spellsource.archive_card(text),
  spellsource.get_latest_card(text, bool)
TO spellsource_authoring_app;
