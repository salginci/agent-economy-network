#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Feature 009, SIMULATED only: the payment unit, flow and process tests (AC-02 to AC-10). Needs Node 26.13.1,
# Docker (the test Registry's database) and `npm ci`. No public network, wallet, funds or transaction.
set -euo pipefail
cd "$(dirname "$0")/.."

# A run must not be able to pick up testnet settings from the caller's environment.
unset AEN_PAYMENT_MODE AEN_PAYMENT_RPC_URL AEN_PAYMENT_FACILITATOR_URL AEN_PAYMENT_ADDRESS AEN_PAYMENT_POLICY

npm test -w packages/payments
npm test -w packages/agent-sdk -- payment
npm test -w examples/personal-assistant
npm test -w examples/e2e -- payment

# No key, wallet, policy or payment state is visible to Git.
if git status --porcelain --untracked-files=all |
  grep -E '\.(pem|key|sqlite)$|payment-policy\.json$|/\.env$|examples/[^/]+/data/'; then
  echo "A key, a policy or local state is visible to Git" >&2
  exit 1
fi
echo "Payment check passed (SIMULATED)."
