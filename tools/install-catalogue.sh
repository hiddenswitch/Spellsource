#!/usr/bin/env bash
# Use an administrative libpq service or pipe the generated SQL to a cluster-local psql.
set -euo pipefail
file=${1:?supply a validated catalogue bundle}
test -s "$file"
emit_sql() {
    echo 'BEGIN; CREATE TEMP TABLE incoming_bundle(encoded text) ON COMMIT DROP;'
    echo 'COPY incoming_bundle FROM STDIN;'
    base64 < "$file" | tr -d '\n'
    printf '\n\\.\n'
    echo "SELECT spellsource.install_authoring_catalogue(convert_from(decode(encoded,'base64'),'UTF8')::jsonb) FROM incoming_bundle;"
    echo 'COMMIT;'
}
case "${2:-}" in
    --sql) emit_sql ;;
    '') emit_sql | psql -X --set ON_ERROR_STOP=1 ;;
    *) echo 'Expected a filename and optional --sql' >&2; exit 2 ;;
esac
