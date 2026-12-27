#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Proves the SDK installs and works outside this repository (D-066, IND-01 to IND-03): builds the two
# tarballs, installs them in an empty temporary directory, type-checks a consumer and runs it.
# Needs Node 26.13.1, `npm ci`, and access to the npm registry or a warm npm cache.
set -euo pipefail
cd "$(dirname "$0")/.."
repo=$PWD
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

npm run -s build:sdk
cp scripts/consumer/consumer.ts "$work/"
cp dist-packages/*.tgz "$work/"
cd "$work"
echo '{ "name": "aen-consumer", "private": true, "type": "module" }' >package.json
version() { node -p "require('$repo/packages/agent-sdk/package.json').devDependencies['$1']"; }
npm install --no-audit --no-fund --prefer-offline --silent ./*.tgz \
  "typescript@$(version typescript)" "@types/node@$(version @types/node)"

if [ -e node_modules/@aen/registry ] || [ -e node_modules/@aen/agents ]; then
  echo "A service package was installed with the SDK" >&2
  exit 1
fi
if grep -rn "@aen/registry\|@aen/agents\|services/registry" node_modules/@aen --include='*.js' --include='*.d.ts' --include='package.json' | grep -v '^\S*:\s*//'; then
  echo "The SDK refers to a service" >&2
  exit 1
fi

# skipLibCheck is off: the shipped declarations must type-check by themselves.
cat >tsconfig.json <<'JSON'
{ "compilerOptions": { "target": "ES2024", "module": "NodeNext", "strict": true, "types": ["node"],
  "skipLibCheck": false, "outDir": "out" }, "include": ["consumer.ts"] }
JSON
npx --no-install tsc -p tsconfig.json
node out/consumer.js
echo "SDK consumer check passed."
