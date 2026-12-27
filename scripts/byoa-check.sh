#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Runs the commands of docs/guides/BRING_YOUR_OWN_AGENT.md: the example seller and buyer, built on the
# SDK, join the local network next to the demo seller and trade. Needs Node 26.13.1, Docker, `npm ci`,
# free ports 8080, 8081, 8091-8093 and 55432, and the npm registry or a warm npm cache.
# It refuses to run where local state or example settings already exist, and removes what it created.
set -euo pipefail
cd "$(dirname "$0")/.."
seller=examples/seller-agent
buyer=examples/buyer-agent

for existing in .aen-local $seller/.env $seller/data $buyer/.env $buyer/data; do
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
  rm -rf .aen-local "$logs" $seller/.env $seller/data $buyer/.env $buyer/data # created by this run
  exit "$status"
}
trap cleanup EXIT

background() { # name, npm arguments...
  local name=$1
  shift
  npm run -s "$@" >"$logs/$name.log" 2>&1 &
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
refuse() { # expected text, command that must fail...
  local expected=$1 out
  shift
  echo "\$ $*   # must fail"
  if out=$("$@" 2>&1); then echo "$out"; echo "Expected failure" >&2; return 1; fi
  echo "$out"
  grep -q -- "$expected" <<<"$out" || { echo "Expected '$expected'" >&2; return 1; }
}

background network local:up
wait_for "$logs/network.log" 'AEN local network is ready'

# The demo seller, so that there are two sellers to choose between.
run 'Registered the seller' npm run -s local:register -- seller
background demo-seller agent:seller
wait_for "$logs/demo-seller.log" 'market agent listening'
run 'The seller is ACTIVE' npm run -s local:verify -- seller

for role in seller buyer; do
  dir=examples/$role-agent
  cp $dir/.env.example $dir/.env
  chmod 600 $dir/.env
  npm run -s local:owner -- example-$role >>$dir/.env
  run 'Registered: Agent ID' npm run -s register -w $dir
  background example-$role serve -w $dir
  wait_for "$logs/example-$role.log" "$([ $role = seller ] && echo 'serving at' || echo 'card served at')"
  run 'SIMULATED DNS' npm run -s local:dns -- $dir/data/registration.json
  run '^ACTIVE' npm run -s verify -w $dir
done
id_of() { node -p "require('./$1').agentId"; }
id_of_file() { node -p "require('$1').agentId"; }
example_seller=$(id_of $seller/data/registration.json)
demo_seller=$(id_of .aen-local/seller.registration.json)

run '"canReceive": true' npm run -s status -w $seller
run '"canSend": true' npm run -s status -w $buyer
sleep 11 # the Registry's public read limit

# Default selection: the lowest Agent ID (the demo seller, registered first), with the other reported.
run "also qualified: $example_seller" npm run -s buy -w $buyer
grep -q "seller $demo_seller" <<<"$last"
grep -q 'outcome REJECTED PRODUCT_NOT_AVAILABLE' <<<"$last"
sleep 11
# By tag, then a complete journey.
run 'status CANCELED' npm run -s buy -w $buyer -- --tag oats
for expected in "seller $example_seller" 'outcome AGREED' 'order PLACED' 'status PLACED' 'cancel CANCELED'; do
  grep -q -- "$expected" <<<"$last" || { echo "Expected '$expected'" >&2; exit 1; }
done
sleep 11
run 'status PLACED' npm run -s buy -w $buyer -- --seller "$example_seller" --quantity 2 --keep

sleep 11
refuse 'Confirm with' npm run -s deactivate -w $seller
run 'signing key is revoked' npm run -s deactivate -w $seller -- --yes
run '"signingKey": "NONE"' npm run -s status -w $seller
refuse 'CHOSEN_SELLER_UNAVAILABLE' npm run -s buy -w $buyer -- --seller "$example_seller"
run '"signingKey": "ACTIVE"' npm run -s local:status -- seller

# Section 2 of the guide: an agent outside the repository, on the built packages only.
sleep 11
run 'Built ' npm run -s build:sdk
mine=$logs/my-seller
mkdir "$mine"
cp $seller/{agent.ts,shop.ts,messages.ts,.env.example} "$mine/"
(cd "$mine" && npm init -y >/dev/null && npm pkg set type=module &&
  npm install --no-audit --no-fund --silent "$OLDPWD"/dist-packages/aen-*.tgz tsx@4.23.15)
sed 's/8091/8093/g' "$mine/.env.example" >"$mine/.env"
chmod 600 "$mine/.env"
npm run -s local:owner -- my-seller >>"$mine/.env"
mine_run() { (cd "$mine" && npx --no-install tsx agent.ts "$@"); }
run 'Registered: Agent ID' mine_run register
(cd "$mine" && exec npx --no-install tsx agent.ts serve) >"$logs/my-seller.log" 2>&1 &
pids+=("$!")
wait_for "$logs/my-seller.log" 'serving at'
run 'SIMULATED DNS' npm run -s local:dns -- "$mine/data/registration.json"
run '^ACTIVE' mine_run verify
sleep 11
run 'status CANCELED' npm run -s buy -w $buyer -- --seller "$(id_of_file "$mine/data/registration.json")"

# A settings mistake is one line that names it.
for role in seller buyer; do
  refuse 'AEN_OWNER_CREDENTIAL is required' env AEN_AGENT_SETTINGS=/dev/null npm run -s status -w examples/$role-agent
  test "$(AEN_AGENT_SETTINGS=/dev/null npm run -s status -w examples/$role-agent 2>&1 | grep -c '    at ')" = 0
done

# No key, credential or state is visible to Git.
test -f $seller/data/keys/signing-key.pem
test -f $buyer/data/keys/signing-key.pem
if git status --porcelain --untracked-files=all | grep -E '\.pem|\.aen-local|/\.env$|examples/[^/]+/data/|\.sqlite'; then
  echo "A private key, credential or local state is visible to Git" >&2
  exit 1
fi
echo "Bring-your-own-agent check passed."
