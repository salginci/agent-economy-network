#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# The licence text is the official one, and manifests and source files agree with it.
set -euo pipefail
cd "$(dirname "$0")/.."
fail() {
  echo "$1" >&2
  exit 1
}

# The SHA-256 of https://www.apache.org/licenses/LICENSE-2.0.txt
node -e '
  const { createHash } = require("node:crypto");
  const text = require("node:fs").readFileSync("LICENSE");
  const official = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30";
  process.exit(createHash("sha256").update(text).digest("hex") === official ? 0 : 1);
' || fail "LICENSE is not the official Apache License 2.0 text"

manifests=$(git ls-files '*package.json' | xargs grep -L '"license": "Apache-2.0"' || true)
[ -z "$manifests" ] || fail "Manifests without the Apache-2.0 licence: $manifests"
sources=$(git ls-files packages services examples scripts | grep -E '\.(ts|mts|mjs|js|sh)$' |
  xargs grep -L 'SPDX-License-Identifier: Apache-2.0' || true)
[ -z "$sources" ] || fail "Source files without an SPDX identifier: $sources"
echo "License check passed."
