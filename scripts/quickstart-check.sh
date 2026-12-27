#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Runs the commands of QUICKSTART.md, in order, and checks their output. Used by CI and to prove a clean
# clone. Needs Node 26.13.1, Docker, `npm ci`, and free ports 8080-8082 and 55432.
# It refuses to run where local state already exists, and removes what it created.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -e .aen-local ] || docker volume inspect aen-local_aen-registry-pg >/dev/null 2>&1; then
  echo "Local AEN state already exists. This check only runs from a clean state (npm run local:reset)." >&2
  exit 1
fi

logs=$(mktemp -d)
pids=()
set -m # each background job gets its own process group, so Ctrl+C can be sent to all of it
cleanup() {
  status=$?
  for pid in ${pids[@]+"${pids[@]}"}; do kill -INT -- "-$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  # Ctrl+C must stop the whole network, including the database.
  if [ "$status" -eq 0 ] && ! grep -q '^Stopped' "$logs/network-again.log"; then
    echo "local:up did not shut down cleanly" >&2
    status=1
  fi
  if [ "$status" -ne 0 ]; then
    tail -n 30 "$logs"/*.log .aen-local/*.log 2>/dev/null || true
  fi
  npm run -s local:reset || true
  rm -rf .aen-local "$logs" # the keys created by this run
  exit "$status"
}
trap cleanup EXIT

background() { # name, npm script
  npm run -s "$2" >"$logs/$1.log" 2>&1 &
  pids+=("$!")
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

stop_all() { # Ctrl+C to every background job, then wait for them
  for pid in ${pids[@]+"${pids[@]}"}; do kill -INT -- "-$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  pids=()
}

background network local:up
wait_for "$logs/network.log" 'AEN local network is ready'

run 'Registered the seller' npm run -s local:register -- seller
background seller agent:seller
wait_for "$logs/seller.log" 'market agent listening'
run 'Registered the buyer' npm run -s local:register -- buyer
background buyer agent:buyer
wait_for "$logs/buyer.log" 'personal agent listening'

run 'The seller is ACTIVE' npm run -s local:verify -- seller
run 'The buyer is ACTIVE' npm run -s local:verify -- buyer
run '"ownershipTruthLabel":"SIMULATED"' curl -sS 'http://localhost:8080/v1/agents?skillId=grocery-price-negotiation'

run 'demo-apples' npm run -s seller:catalog -- put demo-apples --name "Demo apples" --unit kg --list-price 10.00 --floor-price 8.00 --stock 25
run 'target 7.00 USD' npm run -s buyer:limits -- set demo-apples --target 7.00 --max 9.00
sleep 11 # the Registry's public read limit
run 'outcome AGREED' npm run -s buyer:negotiate -- --product demo-apples --quantity 3
negotiation=$(grep -o 'negotiation [0-9a-f-]\{36\}' <<<"$last" | head -1 | cut -d' ' -f2)
sleep 11
run 'status PLACED' npm run -s buyer:order -- place "$negotiation"
run 'status PLACED' npm run -s buyer:order -- status "$negotiation"
run 'status CANCELED' npm run -s buyer:order -- cancel "$negotiation"
run 'status CANCELED' npm run -s buyer:order -- status "$negotiation"
run 'status CANCELED' npm run -s seller:orders -- list
run 'stock 25' npm run -s seller:catalog -- list

# Stop everything and resume: registrations, stock and orders are kept.
stop_all
grep -q '^Stopped' "$logs/network.log"
background network-again local:up
wait_for "$logs/network-again.log" 'AEN local network is ready'
background seller-again agent:seller
wait_for "$logs/seller-again.log" 'market agent listening'
background buyer-again agent:buyer
wait_for "$logs/buyer-again.log" 'personal agent listening'
run '"registration": "ACTIVE"' npm run -s local:status -- seller
run '"registration": "ACTIVE"' npm run -s local:status -- buyer
sleep 11
run 'status CANCELED' npm run -s buyer:order -- status "$negotiation"
run 'stock 25' npm run -s seller:catalog -- list

# Deactivation: the seller leaves discovery and can no longer be traded with.
sleep 11
run 'signing key is revoked' npm run -s local:deactivate -- seller --yes
run '"registration": "DEACTIVATED"' npm run -s local:status -- seller
run '"data":\[\]' curl -sS 'http://localhost:8080/v1/agents?skillId=grocery-price-negotiation'
sleep 11
echo '$ npm run -s buyer:negotiate -- --product demo-apples --quantity 1   # must fail'
if out=$(npm run -s buyer:negotiate -- --product demo-apples --quantity 1 2>&1); then
  echo "$out"
  echo "A deactivated seller was still traded with" >&2
  exit 1
fi
echo "$out"
grep -q 'no counterpart' <<<"$out"

# SEC-1: the private keys this run generated are invisible to Git.
test -f .aen-local/keys/buyer-signing-key.pem
test -f .aen-local/keys/seller-signing-key.pem
if git status --porcelain --untracked-files=all | grep -E '\.pem|\.aen-local'; then
  echo "A private key or local state is visible to Git" >&2
  exit 1
fi
echo "Quickstart check passed."
