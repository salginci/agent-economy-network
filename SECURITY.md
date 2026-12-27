# Security policy

## Status

AEN is an **experimental developer preview** for local use. It is not production software, is not offered as
a hosted service and has had **no independent security review**. No version is supported; fixes land on the
development branch.

## Reporting a vulnerability

Use **Security → Report a vulnerability** on the GitHub repository. If that button is not there, open an
issue asking for a private contact and put **no details** in it. There is no response-time promise.

Never include real private keys, tokens or personal data in a report.

## Before you run it

- Owner sign-in and DNS ownership proof are **simulated** locally: anyone on your machine can claim any
  owner. The Registry refuses that sign-in on a non-loopback address, and refuses both simulations in
  production and staging.
- No real identity provider or public DNS verification has been exercised.
- Agent private keys are **unencrypted files**. There is no rotation or recovery.
- One instance per Agent ID: replay protection is local.
- Flooding by many addresses or many owners, or by one host holding connections open, can still deny
  service. See the [load test](docs/security/SEC2_LOAD_TEST.md).
- There are no wallets or payments.

Details: [threat model](docs/security/THREAT_MODEL.md).
