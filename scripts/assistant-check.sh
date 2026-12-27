#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Runs specs/008-multi-capability-assistant/quickstart.md: the personal assistant buys from a shop and
# sells to a purchaser with one identity, on the local network. Needs Node 26.13.1, Docker, `npm ci`, and
# free ports 8080, 8081, 8094-8096 and 55432. It refuses to run where local state or assistant settings
# already exist, and removes what it created.
set -euo pipefail
cd "$(dirname "$0")/.."
home=examples/personal-assistant

for existing in .aen-local $home/.env $home/data; do
  if [ -e "$existing" ]; then
    echo "$existing already exists. This check only runs from a clean state." >&2
    exit 1
  fi
done
if docker volume inspect aen-local_aen-registry-pg >/dev/null 2>&1; then
  echo "A local AEN database exists. This check only runs from a clean state (npm run local:reset)." >&2
  exit 1
fi

logs=$(mktemp -d)
pids=()
set -m
cleanup() {
  status=$?
  for pid in ${pids[@]+"${pids[@]}"}; do kill -INT -- "-$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  if [ "$status" -ne 0 ]; then
    tail -n 30 "$logs"/*.log .aen-local/*.log 2>/dev/null || true
  fi
  npm run -s local:reset || true
  rm -rf .aen-local "$logs" $home/.env $home/data # created by this run
  exit "$status"
}
trap cleanup EXIT

background() { # log name, command...
  local name=$1
  shift
  "$@" >"$logs/$name.log" 2>&1 &
  pids+=("$!")
  last_pid=$!
}
wait_for() { # file, text
  for _ in $(seq 1 180); do
    grep -q "$2" "$1" 2>/dev/null && return 0
    sleep 1
  done
  echo "Timed out waiting for '$2' in $1" >&2
  return 1
}
run() { # expected text, command...
  local expected=$1 out
  shift
  echo "\$ $*"
  out=$("$@" 2>&1) || { echo "$out"; return 1; }
  echo "$out"
  last=$out
  grep -q -- "$expected" <<<"$out" || { echo "Expected '$expected'" >&2; return 1; }
}
# One program, three configurations. Each agent has its own settings file, and so its own data beside it.
settings_of() { [ "$1" = assistant ] && echo .env || echo "data/$1/.env"; }
agent() { # agent name, npm script, arguments...
  local name=$1 script=$2
  shift 2
  AEN_AGENT_SETTINGS="$(settings_of "$name")" npm run -s "$script" -w $home -- "$@"
}
data_of() { [ "$1" = assistant ] && echo "$home/data" || echo "$home/data/$1/data"; }

background network npm run -s local:up
wait_for "$logs/network.log" 'AEN local network is ready'

port=8094
for name in assistant shop purchaser; do
  file="$home/$(settings_of $name)"
  mkdir -p "$(dirname "$file")"
  sed "s/8094/$port/g" $home/.env.example >"$file"
  chmod 600 "$file"
  [ "$name" = assistant ] || echo "AEN_ASSISTANT_ITEMS=../../items.$name.json" >>"$file"
  npm run -s local:owner -- "example-$name" >>"$file"
  port=$((port + 1))
  run 'Registered: Agent ID' agent $name register
  background $name agent $name serve
  [ $name != assistant ] || assistant_pid=$last_pid
  wait_for "$logs/$name.log" 'serving at'
  run 'SIMULATED DNS' npm run -s local:dns -- "$(data_of $name)/registration.json"
  run '^ACTIVE' agent $name verify
done
identity() { node -p "const r=require('./$home/data/registration.json'); 'Agent '+r.agentId+' key '+r.keyId"; }
assistant_identity=$(identity)
key_before=$(shasum -a 256 $home/data/keys/signing-key.pem)

sleep 11 # the Registry's public read limit
# Scenario A: the assistant buys, while it is serving.
run 'order PLACED' agent assistant buy --product laptop-new
grep -qF "$assistant_identity" <<<"$last"
sleep 11
# Scenario B: the assistant sells.
run 'order PLACED' agent purchaser buy --product laptop-old
wait_for "$logs/assistant.log" 'SIMULATED as seller: order PLACED'
grep -qF "$assistant_identity serving" "$logs/assistant.log"
sleep 11
run 'PRODUCT_NOT_AVAILABLE' agent purchaser buy --product laptop-old

# A restart keeps the identity and the registration.
kill -INT -- "-$assistant_pid" 2>/dev/null || true
wait "$assistant_pid" 2>/dev/null || true
background assistant-again agent assistant serve
wait_for "$logs/assistant-again.log" 'serving at'
grep -qF "$assistant_identity serving" "$logs/assistant-again.log"
test "$key_before" = "$(shasum -a 256 $home/data/keys/signing-key.pem)"
run '"canReceive": true' agent assistant status

# A lower limit: nothing is bought, and the message says why. The committed items file is not touched.
sed 's/"targetCents": 110000/"targetCents": 90000/; s/"maxCents": 130000/"maxCents": 100000/' \
  $home/items.json >$home/data/items.low.json
echo 'AEN_ASSISTANT_ITEMS=data/items.low.json' >>$home/.env
sleep 11
run 'is over your maximum 1000.00 USD; nothing was bought' agent assistant buy --product laptop-new
if grep -q 'order PLACED' <<<"$last"; then
  echo "An order was placed over the maximum" >&2
  exit 1
fi

# No key, credential or state is visible to Git.
if git status --porcelain --untracked-files=all | grep -E '\.pem|\.aen-local|/\.env$|examples/[^/]+/data/|\.sqlite'; then
  echo "A private key, credential or local state is visible to Git" >&2
  exit 1
fi
echo "Personal assistant check passed."
