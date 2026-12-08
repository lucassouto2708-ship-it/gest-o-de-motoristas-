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
export PGOPTIONS='-c client_min_messages=warning'
run() { local db=$1; shift; psql -h "$TMP" -p 54329 -U postgres -d "$db" -v ON_ERROR_STOP=1 -q -At "$@"; }
mostrar() { sed -E 's/^psql:[^ ]+ (NOTICE|ERROR):  /\1: /; s/^NOTICE: //'; }

echo "== instalação nova"
createdb() { psql -h "$TMP" -p 54329 -U postgres -d postgres -q -c "create database $1"; }
createdb nova
run nova -f tests/supabase_stub.sql
run nova -f supabase/schema.sql
run nova -f supabase/schema.sql   # idempotente: rodar de novo não pode quebrar
echo "schema aplicado (2x)"
PGOPTIONS='-c client_min_messages=notice' run nova -o /dev/null -f tests/schema_test.sql 2>&1 | mostrar

echo
echo "== atualização a partir da versão 1"
createdb migra
run migra -f tests/supabase_stub.sql
run migra -f tests/schema_v1.sql
run migra -o /dev/null -f tests/migracao_test.sql
run migra -f supabase/schema.sql
run migra -f supabase/schema.sql
PGOPTIONS='-c client_min_messages=notice' run migra -o /dev/null -v parte_b=1 -f tests/migracao_test.sql 2>&1 | mostrar
