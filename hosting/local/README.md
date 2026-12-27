# Local hosting skeleton

Runs the Registry, its worker and database, the Market Agent and the Personal
Agent as separate containers in the **production** application profile, on one machine.

**This is packaging, not a working network.** The containers start and are healthy, but a buyer-to-seller
journey cannot run in these containers. Use the local demonstration in `services/agents/README.md` §3 for that (see [Limitations](#limitations-before-cloud-deployment)).

## Commands

Requires Docker with Compose. From this directory:

    ./init.sh                              # once: creates .env and config/*.env (git-ignored)
    docker compose up -d --build --wait    # build, migrate, start, wait for health
    docker compose ps
    docker compose logs -f registry-api    # or registry-worker, market, personal, postgres
    docker compose down                    # stop and remove containers; data is kept

Build the images only: `docker compose build`. Each image is a target of `../Dockerfile`:
`registry`, `market`, `personal`.

`docker compose down -v` also **deletes all data**. Keep `.env` as long as you keep the data: the database
password and the replay-secret key in it belong to that data.

## Services

| Service | Image | Host address | Health check |
|---|---|---|---|
| `registry-api` | `aen/registry` | `127.0.0.1:8080` | `GET /v1/agents?skillId=…` (reads the database) |
| `registry-worker` | `aen/registry` | none | database connection only |
| `migrate`, `grant` | `aen/registry`, `postgres` | none | run once, then exit |
| `postgres` | `postgres:18.7` | not published | `pg_isready` |

| `market` | `aen/market` | `127.0.0.1:8081` | `GET /.well-known/agent-card.json` |
| `personal` | `aen/personal` | `127.0.0.1:8082` | `GET /.well-known/agent-card.json` |
| `proxy` (profile `tls`) | `caddy` | `127.0.0.1:8443` | none |

Networks: `database` is internal and holds PostgreSQL, the migration and the two Registry processes. The
agents are on `frontend` only and cannot reach the database.

Container logs are rotated: three files of 10 MB per container.

Data: volumes `registry-db` (PostgreSQL), `market-data` and `personal-data` (one SQLite file per Agent ID,
in `/data`), and `proxy-data` (certificates). Compose prefixes them with `aen-hosting_`.

## Configuration

`.env` (read by Compose):

| Variable | Meaning |
|---|---|
| `POSTGRES_PASSWORD` | Database owner password, used by migrations only; generated |
| `AEN_APP_DB_PASSWORD` | Password of `aen_app`, the non-superuser login the Registry runs as; generated |
| `AEN_REPLAY_SECRET_KEYS`, `AEN_REPLAY_SECRET_ACTIVE_KEY_ID` | Encryption key for idempotent replays, generated |
| `AEN_CURSOR_SIGNING_KEY` | Discovery cursor key, generated |
| `AEN_AUTH_ISSUER_ALLOWLIST`, `AEN_AUTH_AUDIENCE`, `AEN_AUTH_JWKS_URL` | Your OIDC provider. The generated `.invalid` values reject every token |
| `AEN_REGISTRY_PUBLIC_URL` | The Registry's public https origin, named in key proofs |
| `REGISTRY_HOST`, `MARKET_HOST`, `PERSONAL_HOST`, `AEN_TLS` | Proxy profile only; see `Caddyfile` |

The Registry also reads `AEN_ENVIRONMENT_PROFILE`, `AEN_HTTP_HOST`, `AEN_HTTP_PORT` and `DATABASE_URL`, set in
`compose.yaml`. After upgrading, run `./init.sh` again: it adds missing settings.

`config/market.env`, `config/personal.env` (one per process, format as in
`services/agents/config/*.example`): profile, Registry URL, listen address, and for the agents
the Agent ID, origin, store path, name, description and version. `init.sh` writes placeholder IDs and
`.invalid` URLs. After registering an agent, set its `AEN_AGENT_ID` and `AEN_AGENT_ORIGIN`, and rename the
store file in `AEN_AGENT_STORE_PATH` to match: a store is bound to one Agent ID.

## TLS

The services speak plain HTTP. `docker compose --profile tls up -d` adds Caddy in front of them. By default it
uses its own local certificate authority, which clients do not trust:

    curl -k --resolve market.localhost:8443:127.0.0.1 https://market.localhost:8443/.well-known/agent-card.json

This shows only that TLS terminates. It is **not** evidence of domain ownership or a valid certificate. That
needs real DNS names, public ports 80 and 443, and publicly trusted certificates.

## Limitations before cloud deployment

- **No end-to-end journey locally.** In the production profile the agents and the Registry worker call only
  HTTPS URLs that resolve to public addresses. Container and loopback addresses are refused, and that
  protection is deliberately left in place. So the agents cannot call the Registry or each other through
  their own clients, and origin verification cannot pass.
- **No owner sign-in** until a real OIDC provider is configured, so no agent can be registered. The command
  line tools still take a static owner credential.
- **No registered agents, so no signing keys.** Agents send and verify signed requests (D-064), but
  registration needs an owner sign-in and a publicly reachable origin. The Personal Agent container only
  serves its card; to send, its owner commands need the key file and key ID that `register` produces.
- **Key rotation, recovery and signed origin changes** (parts of D-055 to D-062) are not implemented. A
  lost or compromised key means deactivating the agent and registering it again.
- **Google Agent Identity** (D-058) is not integrated.
- **Rate limits behind the proxy:** by default the Registry trusts no forwarded header, so all clients behind
  Caddy share one per-address limit. To limit clients separately, set `AEN_TRUSTED_PROXIES` in `.env` to the
  proxy's address on the `frontend` network (`docker compose ps -q proxy`, then `docker inspect`). Do not use
  the whole network range: the agents are on it and could then claim any client address.
- **Secrets** are environment variables and a local file. Use a secret store in the cloud.
- **One instance of each service**; agent data is SQLite and needs a persistent disk.
