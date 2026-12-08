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
  parent_value jsonb;
  segment text;
  array_length integer;
BEGIN
  IF cards_patch IS NULL THEN
    RETURN result;
  END IF;

  IF jsonb_typeof(cards_patch) = 'array' THEN
    FOR op_item IN SELECT value FROM jsonb_array_elements(cards_patch) LOOP
      op_name := coalesce(op_item ->> 'op', 'replace');
      -- Split before decoding so an escaped slash stays inside its key.
      -- Decode ~1 first so a literal ~1 (encoded as ~01) survives.
      path_parts := ARRAY(
        SELECT replace(replace(part, '~1', '/'), '~0', '~')
        FROM unnest(string_to_array(trim(leading '/' FROM coalesce(op_item ->> 'path', '')), '/'))
          WITH ORDINALITY AS segments(part, position)
        ORDER BY position
      );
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
      ELSIF cardinality(path_parts) > 3 THEN
        parent_value := result;
        FOREACH segment IN ARRAY path_parts[1:cardinality(path_parts)-1] LOOP
          IF jsonb_typeof(parent_value) = 'array' THEN
            IF segment !~ '^(0|[1-9][0-9]*)$' OR segment::numeric >= jsonb_array_length(parent_value) THEN
              RAISE EXCEPTION 'Invalid array index in card patch: %', segment;
            END IF;
            parent_value := parent_value -> segment::integer;
          ELSE
            parent_value := parent_value -> segment;
          END IF;
        END LOOP;
        leaf_field := path_parts[cardinality(path_parts)];
        IF jsonb_typeof(parent_value) = 'array' THEN
          array_length := jsonb_array_length(parent_value);
          IF leaf_field = '-' AND op_name = 'add' THEN
            path_parts[cardinality(path_parts)] := array_length::text;
          ELSIF leaf_field !~ '^(0|[1-9][0-9]*)$'
             OR leaf_field::numeric > array_length
             OR (leaf_field::numeric = array_length AND op_name <> 'add') THEN
            RAISE EXCEPTION 'Invalid array index in card patch: %', leaf_field;
          END IF;
        ELSIF jsonb_typeof(parent_value) IS DISTINCT FROM 'object' THEN
          RAISE EXCEPTION 'Missing parent in card patch: %', op_item ->> 'path';
        END IF;
        IF op_name IN ('replace', 'remove') AND result #> path_parts IS NULL THEN
          RAISE EXCEPTION 'Missing target in card patch: %', op_item ->> 'path';
        END IF;
        IF op_name = 'remove' THEN
          result := result #- path_parts;
        ELSIF op_name = 'add' AND jsonb_typeof(parent_value) = 'array' THEN
          result := jsonb_insert(result, path_parts, coalesce(op_item -> 'value', 'null'::jsonb));
        ELSIF op_name IN ('add', 'replace') THEN
          result := jsonb_set(result, path_parts, coalesce(op_item -> 'value', 'null'::jsonb), true);
        ELSE
          RAISE EXCEPTION 'Unknown card patch operation: %', op_name;
        END IF;
      ELSIF cardinality(path_parts) = 3 THEN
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
