#!/usr/bin/env bash
# Testa supabase/schema.sql num Postgres local descartável (precisa de postgres >= 15 instalado).
set -euo pipefail
# initdb não roda como root: nesse caso, reexecuta como o usuário postgres
if [ "$(id -u)" = 0 ] && id postgres >/dev/null 2>&1; then exec runuser -u postgres -- "$(realpath "$0")" "$@"; fi
cd "$(dirname "$0")/.."
PGBIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}
TMP=$(mktemp -d)
trap '"$PGBIN/pg_ctl" -D "$TMP/db" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT
"$PGBIN/initdb" -D "$TMP/db" -U postgres -A trust >/dev/null
"$PGBIN/pg_ctl" -D "$TMP/db" -o "-k $TMP -p 54329 -c listen_addresses=''" -l "$TMP/log" start >/dev/null
PSQL=(psql -h "$TMP" -p 54329 -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At -c 'set client_min_messages = warning')

"${PSQL[@]}" -f tests/supabase_stub.sql
"${PSQL[@]}" -f supabase/schema.sql
"${PSQL[@]}" -f supabase/schema.sql   # idempotente: rodar de novo não pode quebrar
echo "schema aplicado (2x)"

# Os testes usam NOTICE para cada "ok"
psql -h "$TMP" -p 54329 -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At -o /dev/null -f tests/schema_test.sql 2>&1 \
  | sed -E 's/^psql:[^ ]+ (NOTICE|ERROR):  /\1: /; s/^NOTICE: //'
