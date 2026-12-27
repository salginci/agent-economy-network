#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Runs inside the container of scripts/linux-check.sh: starts Docker, then, as a non-root user, clones the
# repository mounted at /src and runs every check.
set -euo pipefail

if [ "$(id -u)" = 0 ]; then
  dockerd >/var/log/dockerd.log 2>&1 &
  for _ in $(seq 1 60); do
    docker info >/dev/null 2>&1 && break
    sleep 1
  done
  docker info >/dev/null || { tail -n 40 /var/log/dockerd.log; exit 1; }
  git config --system --add safe.directory '*'
  exec su - developer -c 'bash /src/scripts/linux/run.sh'
fi

# The Docker daemon shares this container's loopback, as on a developer's machine. Without this,
# Testcontainers sees it is inside a container and connects through the bridge gateway, which the tests'
# external-network guard refuses.
export TESTCONTAINERS_HOST_OVERRIDE=localhost
export NO_COLOR=1 # plain logs, so that the test totals can be read from them
git clone -q /src "$HOME/aen"
cd "$HOME/aen"
. /etc/os-release
echo "== $PRETTY_NAME $(uname -m), node $(node -v), $(docker --version), commit $(git rev-parse --short HEAD)"

step() {
  local name=$1
  shift
  if "$@" >"$HOME/step.log" 2>&1; then
    echo "OK   $name"
  else
    echo "FAIL $name"
    tail -n 60 "$HOME/step.log"
    exit 1
  fi
}
step "npm ci" npm ci --no-audit --no-fund
step "license check" ./scripts/license-check.sh
for workspace in services/registry services/agents packages/protocol packages/agent-sdk \
  examples/seller-agent examples/buyer-agent examples/personal-assistant examples/e2e; do
  for task in typecheck lint format:check; do
    step "$task $workspace" npm run "$task" -w "$workspace"
  done
done
step "OpenAPI lint" npm run lint:openapi -w services/registry
for workspace in services/registry packages/agent-sdk services/agents examples/seller-agent \
  examples/buyer-agent examples/personal-assistant examples/e2e; do
  # Test files start their own PostgreSQL containers. In this nested setup, one worker per CPU of a large
  # machine can exceed the 3-minute setup limit, so use as many as GitHub's runner has.
  step "test $workspace" npm test -w "$workspace" -- --maxWorkers=4
  grep -E '^ +Tests ' "$HOME/step.log" | tail -n 1 || echo "     (no test total found)"
done
for check in quickstart-check byoa-check assistant-check sdk-consumer-check compose-check; do
  # The Compose images are the largest: first free what the tests left in this disposable daemon.
  [ "$check" != compose-check ] || docker system prune --all --force --volumes >/dev/null
  step "$check" "./scripts/$check.sh"
done
step "local demo" npm run demo:local -w services/agents -- --product demo-apples --name "Demo apples" \
  --unit kg --list-price 10 --floor-price 8 --stock 5 --target 8 --max 9 --quantity 2
echo "Linux check passed."
