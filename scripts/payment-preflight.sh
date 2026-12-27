#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Read-only checks before a testnet run (Feature 009 T020): chain, token, facilitator, policy and wallet
# balance. It signs and sends no transaction. Uses the settings file in AEN_AGENT_SETTINGS, or the personal
# assistant's .env.
set -euo pipefail
cd "$(dirname "$0")/.."
exec npm run -s payments -w examples/personal-assistant -- preflight
