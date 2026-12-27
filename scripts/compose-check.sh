#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Builds the hosting images, starts the Compose stack under its own project name, and checks health, the
# restricted database login and that data survives a recreate. It deletes only what it created.
set -euo pipefail
cd "$(dirname "$0")/../hosting/local"
if [ -e .env ] || [ -e config ]; then
  echo "hosting/local already has settings; run this in a clean checkout" >&2
  exit 1
fi
export AEN_IMAGE_PREFIX=aen-check
compose() { docker compose -p aen-check "$@"; }
cleanup() {
  compose down -v --rmi local >/dev/null 2>&1 || true
  docker rmi aen-check/registry:local aen-check/market:local aen-check/personal:local >/dev/null 2>&1 || true
  rm -rf .env config
}
trap cleanup EXIT
sql() { compose exec -T postgres psql -U aen -d aen_registry -Atc "$1"; }

./init.sh
compose up -d --build --wait
for id in $(compose ps -q); do
  test "$(docker inspect -f '{{index .HostConfig.LogConfig.Config "max-size"}}' "$id")" = 10m
done
test "$(sql "select rolsuper from pg_roles where rolname='aen_app'")" = f
test "$(sql "select distinct usename from pg_stat_activity where application_name like 'aen%'")" = aen_app
sql "insert into rate_limit_bucket values ('kept', now(), 1), ('expired', now() - interval '3 days', 1)" >/dev/null
compose down
compose up -d --wait
sleep 5 # the worker's first retention run
test "$(sql "select scope_key from rate_limit_bucket where scope_key in ('kept','expired')")" = kept
curl -fsS -o /dev/null 'http://127.0.0.1:8080/v1/agents?skillId=check'
if compose logs registry-api registry-worker | grep -E 'permission denied|retention failed'; then exit 1; fi
echo "Compose check passed."
