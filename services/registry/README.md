# AEN Agent Registry (Feature 001: Agent Registration & Discovery)

The Registry lets an authenticated owner register an A2A agent, prove control of its origin with a
DNS TXT challenge, and make the agent discoverable once its Agent Card has been verified. It is a
local/test reference implementation. It touches no wallets, keys, payments or chains, and it
needs no cloud resources.

Behaviour is defined by the approved specification in
[`specs/001-agent-registration-discovery/`](../../specs/001-agent-registration-discovery/). Start with
`spec.md`, then `plan.md`, `data-model.md` and `contracts/openapi.yaml`. Design decisions are recorded
in [`docs/decisions/ARCHITECTURE_DECISIONS.md`](../../docs/decisions/ARCHITECTURE_DECISIONS.md).

## Contents

1. [Requirements](#1-requirements)
2. [Local setup](#2-local-setup)
3. [Commands](#3-commands)
4. [Environment profiles and the startup guard](#4-environment-profiles-and-the-startup-guard)
5. [Simulated labelling and local tooling](#5-simulated-labelling-and-local-tooling)
6. [Test policy: no external network](#6-test-policy-no-external-network)
7. [Refreshing pinned snapshots and the A2A schema](#7-refreshing-pinned-snapshots-and-the-a2a-schema)
8. [Owner guidance: DNS TXT records](#8-owner-guidance-dns-txt-records)
9. [Running locally: API and worker (local/demo only)](#9-running-locally-api-and-worker-localdemo-only)
10. [Production use](#10-production-use)

## 1. Requirements

- Node.js 26 (`engines: >=26`) and npm.
- Docker, for the local PostgreSQL in `docker-compose.local.yml` and for the Testcontainers used by
  the integration, contract and security tests.

Install the pinned dependencies once from the **repository root** with `npm ci`. The repository uses
npm workspaces with a single root `package-lock.json` (D-038). The scripts below can be run either
from this directory (`npm run <script>`) or from the repository root (`npm run <script> -w
services/registry`).

## 2. Local setup

For a ready local network, use the [Quickstart](../../QUICKSTART.md) (`npm run local:up`). The steps below
run the Registry by hand; [`.env.example`](.env.example) lists the settings.

A local-only PostgreSQL 18 is defined in `docker-compose.local.yml`. It binds to `127.0.0.1:55432`
only, and its credentials are local placeholders. It is not for production.

```sh
docker compose -f docker-compose.local.yml up -d
export DATABASE_URL='postgres://aen_dev:aen_dev_local_only@127.0.0.1:55432/aen_registry_dev'
npm run db:migrate
```

Stop it with `docker compose -f docker-compose.local.yml down`. Add `-v` to also delete its data
volume.

## 3. Commands

These are the npm scripts defined in `package.json` (T008):

| Command                                                                      | What it does                                                                      |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `npm run typecheck`                                                          | TypeScript type check (`tsc`, no output files)                                    |
| `npm run lint`                                                               | ESLint                                                                            |
| `npm run format:check`                                                       | Prettier check                                                                    |
| `npm test`                                                                   | All Vitest projects: unit, integration, contract, security                        |
| `npm run test:unit` / `test:integration` / `test:contract` / `test:security` | One Vitest project                                                                |
| `npm run db:migrate` / `db:migrate:down`                                     | Apply / roll back the SQL migrations in `db/migrations` against `DATABASE_URL`    |
| `npm run lint:openapi`                                                       | Lint `contracts/openapi.yaml` with the pinned Redocly CLI (telemetry off)         |
| `npm run start:api`                                                          | **Local/demo only:** start the API process with `tsx` (section 9)                 |
| `npm run start:worker`                                                       | **Local/demo only:** start the verification worker process with `tsx` (section 9) |

The local tools in `tools/` run directly with Node's built-in TypeScript support (section 5). The
`start:*` scripts use `tsx`, a development dependency, and are meant for local development and demos
only (section 9). Production deployment is described separately in section 10.

## 4. Environment profiles and the startup guard

Every process reads `AEN_ENVIRONMENT_PROFILE`: `production`, `staging`, `local` or `test`. **A missing
or unknown profile is treated as `production`.** The local-only switches all default to off:

| Variable                          | Default | Allowed in                                                               |
| --------------------------------- | ------- | ------------------------------------------------------------------------ |
| `AEN_LOCAL_DEVELOPMENT_ENABLED`   | `false` | `local`, `test` (enables the `http://localhost:<port>` origin exception) |
| `AEN_AUTH_MOCK_PRINCIPAL_ENABLED` | `false` | `local`, `test` (accepts `Bearer mock.<base64url({"iss","sub"})>`)       |
| `AEN_DNS_SIMULATED_ENABLED`       | `false` | `local`, `test` (in-memory Simulated DNS zone)                           |

The **startup guard** (`src/config/startupGuard.ts`) runs before the API or worker opens any socket
or database pool. In `production` or `staging` it refuses to start if any of these switches is
enabled. It also refuses if the configuration production needs is missing: issuer allowlist,
audience, JWKS URL, replay-secret keys, cursor signing key, or database URL. Booleans must be
exactly `true` or `false`; any other value is a configuration error.

Other configuration:

| Variable                                                              | Purpose                                                                              |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `DATABASE_URL`                                                        | PostgreSQL connection string                                                         |
| `AEN_AUTH_ISSUER_ALLOWLIST`, `AEN_AUTH_AUDIENCE`, `AEN_AUTH_JWKS_URL` | OIDC JWT verification (the owner principal is the token's `(iss, sub)`)              |
| `AEN_REPLAY_SECRET_KEYS`, `AEN_REPLAY_SECRET_ACTIVE_KEY_ID`           | Keys (`keyId:base64Key`, comma-separated) for the encrypted idempotent-replay secret |
| `AEN_CURSOR_SIGNING_KEY`                                              | Base64 key for the HMAC on pagination cursors                                        |
| `AEN_HTTP_HOST`, `AEN_HTTP_PORT`                                      | API listen address (defaults `127.0.0.1:8080`)                                       |
| `AEN_LOG_LEVEL`                                                       | Pino log level (default `info`)                                                      |
| `AEN_DNS_SIMULATED_SOCKET_DIR`                                        | Directory of the Simulated DNS seeding socket (local/test only; section 5)           |

Use clearly named placeholders in example configuration and never commit real keys. Generate local
keys with, for example, `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`.

## 5. Simulated labelling and local tooling

Every challenge, attempt, lifecycle event and owner or public agent view carries a `truthLabel`
for the ownership proof: `LIVE` or `SIMULATED`. **Anything proven with the Simulated DNS adapter is
labelled `SIMULATED`.** Simulated proofs show that the flow works locally. They are not evidence
that the owner controls a real domain.

Two local tools support the walkthrough in `quickstart.md` §3:

- **Fixture A2A agent** (`tools/fixtureAgent.ts`). It serves an A2A v1.0.1 Agent Card at
  `/.well-known/agent-card.json`, on the loopback interface only (`127.0.0.1` and `::1`).
  The valid card declares JSON-RPC, gRPC and HTTP+JSON interfaces. The invalid variants are
  `invalid-json`, `missing-required`, `unsupported-protocol-version` and `foreign-interface`.

  ```sh
  node tools/fixtureAgent.ts --port 4100 --variant valid
  ```

- **Simulated DNS seeding CLI** (`tools/seedSimulatedDns.ts`). It adds or clears TXT records in the
  worker's in-memory zone (D-027):

  ```sh
  node tools/seedSimulatedDns.ts add <recordName> <recordValue>
  node tools/seedSimulatedDns.ts clear [<recordName>]
  ```

  It talks to an owner-only Unix domain socket. The socket's directory is mode 0700 and the socket
  itself 0600. The default path is `<os tmpdir>/aen-registry-<uid>/simulated-dns.sock`; set
  `AEN_DNS_SIMULATED_SOCKET_DIR` to choose another directory, or pass `--socket <path>` to the CLI.
  The socket exists only while a worker runs in the `local` or `test` profile with
  `AEN_DNS_SIMULATED_ENABLED=true`. There is no TCP or HTTP control endpoint. The CLI never echoes
  record values.

## 6. Test policy: no external network

All automated tests use mocks or isolated local environments (R-20, Constitution VIII):

- **Database:** each container-backed test file starts its own PostgreSQL container with
  Testcontainers. At most two run at once (`vitest.config.ts`, T101).
- **DNS:** the Simulated DNS adapter and an in-process test resolver.
- **Agents:** local TLS and HTTP fixture servers.
- **Guard:** `test/support/noExternalNetwork.ts` is loaded by every project. It fails any test that
  opens a TCP/TLS connection to a non-loopback host or resolves a non-localhost name.
- **Contract audit:** every response served by a test app is checked against the OpenAPI contract
  (`test/support/contractAudit.ts`, T096). A test file fails if any response has an undeclared
  status or a body that doesn't match its schema.

Tests never use mainnet, testnet, real wallets, real DNS for real domains, or production credentials.

## 7. Refreshing pinned snapshots and the A2A schema

These files are vendored and pinned. Each one has a `.meta.json` recording its source, retrieval
date, entry count and SHA-256. The loaders verify the checksum at startup and fail fast if a file
was modified.

| File                                                                               | Source                                                                                                       | Used for                                    |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `src/egress/data/iana-ipv4-special-registry.csv`, `iana-ipv6-special-registry.csv` | IANA IPv4/IPv6 Special-Purpose Address Registries                                                            | Egress address policy (FR-006, D-014, R-05) |
| `src/domain/origin/data/special-use-domain.csv`                                    | IANA Special-Use Domain Names registry                                                                       | Hostname eligibility (FR-023, R-17)         |
| `src/a2a/schema/agent-card-v1.0.1.json`                                            | `https://a2a-protocol.org/v1.0.1/spec/a2a.json`, normative reference `a2aproject/A2A` tag v1.0.1 `a2a.proto` | Agent Card validation (FR-005, D-024)       |

A refresh is a **reviewed change**, never an automatic update:

1. Download the new file from the source listed in its `.meta.json`. Do this outside the test
   suite, which forbids external network access.
2. Replace the file and update **every** field in its `.meta.json`: dates, entry count and
   `sha256` (for example `shasum -a 256 <file>`).
3. Review the differences: new or removed reserved ranges or names, and schema changes that affect
   required fields or interface bindings.
4. Run `npm run typecheck`, `npm run lint` and `npm test`. The address-policy, eligibility and
   card-validation tests must pass.
5. Record the change, and for the A2A schema any version change, in the decision log for owner
   approval (Constitution XII). A new A2A version is a protocol change, not a refresh.

`.prettierignore` excludes these directories so that formatting never changes the pinned bytes.

## 8. Owner guidance: DNS TXT records

To prove control of an origin, publish the TXT record returned at registration (or renewal):

- **Name:** `_aen-verification.<your-hostname>` (the `recordName` in the response).
- **Value:** the exact `recordValue`, `aen-verification=<token>`. It is shown once. An exact
  idempotent replay of the same request within 24 hours returns it again.
- **TTL:** use a low TTL, for example **60 seconds**. Recursive resolvers may cache a missing or old
  answer for the record's TTL, and the Registry can't override that (R-07). If an attempt fails with
  a DNS result code right after you publish, wait for the TTL to pass before requesting another
  attempt.
- **Limits:** a challenge expires after 60 minutes and allows five started attempts. Renew it only
  after it expires or uses all five attempts. Each renewal invalidates the previous record value.
- **After activation:** the record has served its purpose. A later origin change issues a new
  challenge for the new hostname.

## 9. Running locally: API and worker (local/demo only)

> These commands are for **local development and demonstrations**. They run TypeScript through
> `tsx`, a development dependency, use the `local` profile with the mock principal and Simulated
> DNS, and must never be used for staging or production (the startup guard refuses those profiles
> with these switches anyway).

Start PostgreSQL and apply the migrations first (section 2). Then export the same environment in
**each** terminal. Generate the two keys once and reuse them in both terminals:

```sh
export AEN_ENVIRONMENT_PROFILE=local
export AEN_LOCAL_DEVELOPMENT_ENABLED=true
export AEN_AUTH_MOCK_PRINCIPAL_ENABLED=true
export AEN_DNS_SIMULATED_ENABLED=true
export AEN_REGISTRY_PUBLIC_URL=http://localhost:8080          # required to register agent signing keys
export DATABASE_URL='postgres://aen_dev:aen_dev_local_only@127.0.0.1:55432/aen_registry_dev'
export AEN_REPLAY_SECRET_KEYS='local1:<base64 32-byte key>'      # placeholder: generate locally
export AEN_REPLAY_SECRET_ACTIVE_KEY_ID=local1
export AEN_CURSOR_SIGNING_KEY='<base64 32-byte key>'             # placeholder: generate locally
# Optional: AEN_HTTP_PORT (default 8080), AEN_DNS_SIMULATED_SOCKET_DIR (default <os tmpdir>/aen-registry-<uid>)
```

Generate a key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`.
Never commit real keys.

| Terminal | Command                                                         | What it does                                                        |
| -------- | --------------------------------------------------------------- | ------------------------------------------------------------------- |
| 1        | `npm run start:api`                                             | Starts the API on `http://127.0.0.1:8080`                           |
| 2        | `npm run start:worker`                                          | Starts the verification worker and the Simulated DNS seeding socket |
| 3        | `node tools/fixtureAgent.ts --port 4100`                        | Starts a local A2A agent at `http://localhost:4100`                 |
| 4        | `node tools/seedSimulatedDns.ts add <recordName> <recordValue>` | Seeds the Simulated DNS zone after registration                     |

The seeding CLI must use the same `AEN_DNS_SIMULATED_SOCKET_DIR` as the worker (or both leave it
at the default). Requests use the mock principal:

```sh
TOKEN="mock.$(node -e 'process.stdout.write(Buffer.from(JSON.stringify({iss:"https://mock-issuer.local",sub:"demo-owner"})).toString("base64url"))')"
curl -s -X POST http://127.0.0.1:8080/v1/agents \
  -H "Authorization: Bearer $TOKEN" -H "Idempotency-Key: $(uuidgen)" \
  -H 'content-type: application/json' -d '{"origin":"http://localhost:4100"}'
```

Continue with the steps in `specs/001-agent-registration-discovery/quickstart.md` §3. Stop each
process with Ctrl+C. The worker removes its seeding socket on shutdown.

## Agent signing keys (D-064)

| Variable                  | Meaning                                                                                                                           |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `AEN_AGENT_SIGNING_KEYS`  | `optional` (default): keyless registration still works. `required`: every registration needs a key and proof (D-060-A)            |
| `AEN_REGISTRY_PUBLIC_URL` | This Registry's own `https` origin (`http` on loopback for development), named in key proofs. Without it no key can be registered |

An agent with a key cannot change origin, and a key cannot be rotated or recovered yet: deactivate the agent
(which revokes the key) and register again.

## 10. Production use

Container images and a local production-profile setup are in [`hosting/local`](../../hosting/local/README.md);
that is not a deployment to any environment. In `production` or
`staging` the processes need the real OIDC configuration (issuer allowlist, audience, JWKS URL), the
replay-secret keys, the cursor signing key and a database URL. The startup guard refuses every
local-only switch there (section 4). The `start:*` scripts and the tools in `tools/` are not a
production deployment method.

## Preview defaults (D-068)

- `AEN_AGENT_SIGNING_KEYS` is `required` by default and needs `AEN_REGISTRY_PUBLIC_URL`; `optional` is for
  old clients only.
- `AEN_AUTH_MOCK_PRINCIPAL_ENABLED` works only with a loopback `AEN_HTTP_HOST`.
- `AEN_TRUSTED_PROXIES` (default empty) names the proxies whose `X-Forwarded-For` is believed.
- The worker removes expired temporary records, and domain challenges a week after they were replaced;
  run it. An agent's current challenge and all audit history are kept (D-068, D-069).
