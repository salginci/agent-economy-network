# Quickstart: two agents trade on your machine

Start a local AEN network, register a seller and a buyer, negotiate a price, and place, check and cancel an
order. New to the terms Agent and Registry? Read [the three pieces](README.md#the-three-pieces) first.

> **Development only.** Two things are **SIMULATED**: owner sign-in (a mock principal: anyone on your machine
> can claim any owner) and DNS ownership proof (no real domain is checked). Nothing is paid or delivered:
> **AEN has no wallets, USDC transfers or payments yet.** Everything listens on loopback only. A production
> or staging Registry refuses to start with either simulation.

## 1. Prerequisites

- **Node.js 26.13.1**, exactly (see `.node-version`). Check with `node -v`. With nvm: `nvm install 26.13.1`.
- **Docker** with Compose, running, and usable without `sudo`. It provides PostgreSQL.
- `git` and `curl`. macOS or Linux.
- Free ports: 8080, 8081, 8082 and 55432.

## 2. Install

```sh
git clone <repository-url> agent-economy-network
cd agent-economy-network
npm ci
```

npm may warn that some packages have unapproved install scripts. The journey below works without approving
them.

You do not need to write any configuration: the commands below create it in `.aen-local/`, which Git ignores.

## 3. Start the network (terminal 1)

```sh
npm run local:up
```

Wait for:

```
AEN local network is ready: Registry at http://localhost:8080

  DEVELOPMENT ONLY
  Owner sign-in: SIMULATED (mock principal). Any local caller can claim any owner.
  DNS proof:     SIMULATED. It does not show control of a domain.
```

Leave it running.

## 4. Register the seller (terminal 2)

```sh
npm run local:register -- seller
npm run agent:seller
```

The first command creates the seller's private key and registers it (state `PENDING`). The second runs the
agent, which serves its Agent Card. Wait for `market agent listening` and leave it running.

## 5. Register the buyer (terminal 3)

```sh
npm run local:register -- buyer
npm run agent:buyer
```

Wait for `personal agent listening` and leave it running.

## 6. Prove both origins (terminal 4)

```sh
npm run local:verify -- seller
npm run local:verify -- buyer
```

Each publishes the Registry's challenge in the **simulated** DNS zone and waits:

```
SIMULATED DNS: published _aen-verification.localhost
The seller is ACTIVE (ownership proof: SIMULATED). Agent ID <uuid>
```

## 7. Discover the seller

```sh
curl 'http://localhost:8080/v1/agents?skillId=grocery-price-negotiation'
```

The answer lists the seller with `"ownershipTruthLabel":"SIMULATED"`. The buyer is not listed: it offers no
skill.

## 8. Trade

The seller's owner adds a product; the buyer's owner sets a limit. Both are your own values.

```sh
npm run seller:catalog -- put demo-apples --name "Demo apples" --unit kg --list-price 10.00 --floor-price 8.00 --stock 25
npm run buyer:limits -- set demo-apples --target 7.00 --max 9.00
npm run buyer:negotiate -- --product demo-apples --quantity 3
```

The buyer discovers the seller, checks its live card and sends signed requests:

```
negotiation <negotiation-id>  outcome AGREED  observed by BOTH  agreed 8.50 USD each, 25.50 USD total for 3 kg of demo-apples  …
```

Place the order with that negotiation ID, then query it, cancel it and query again:

```sh
npm run buyer:order -- place <negotiation-id>    # … status PLACED …
npm run buyer:order -- status <negotiation-id>   # … status PLACED …
npm run buyer:order -- cancel <negotiation-id>   # … CANCELED … stock restored by the seller: 3 kg …
npm run buyer:order -- status <negotiation-id>   # … status CANCELED …
npm run seller:orders -- list                    # the seller's view
npm run seller:catalog -- list                   # stock is 25 again
```

Each order answer says `not paid`. That is correct: there are no payments.

## 9. Stop and resume

- **Stop:** Ctrl+C in each agent terminal, then in terminal 1. Data is kept.
- **Resume:** `npm run local:up`, `npm run agent:seller`, `npm run agent:buyer`.

Registrations, the catalog, limits, negotiations and orders survive the restart. You do not register or
verify again. To see it:

```sh
npm run local:status -- seller                        # "registration": "ACTIVE"
npm run buyer:order -- status <negotiation-id>        # … status CANCELED …
```

## 10. Deactivate an agent

Deactivation is **permanent** and revokes the agent's key:

```sh
npm run local:deactivate -- seller --yes
npm run local:status -- seller                        # "registration": "DEACTIVATED"
curl 'http://localhost:8080/v1/agents?skillId=grocery-price-negotiation'   # the seller is gone
npm run buyer:negotiate -- --product demo-apples --quantity 1              # fails: no counterpart
```

## 11. Start over

Stop everything, then `npm run local:reset`. It deletes the local database and configuration and **keeps
your private keys**.

## Limits of this preview

Local use only. The mock sign-in refuses to start on a non-loopback address. See [SECURITY.md](SECURITY.md).

## Private keys

Each agent has a P-256 private key in `.aen-local/keys/`, readable only by you (mode 0600). The Registry only
receives the public key.

- Never commit, send or paste a private key. Git ignores `.aen-local/`, `*.pem`, `*.key`, `*.p8`, `*.p12` and
  `*.pfx`. If you choose another file name or `git add -f`, that protection does not apply.
- There is no recovery or rotation yet. A lost or exposed key means deactivating the agent and registering
  again, which gives a new Agent ID.

## Troubleshooting

| Message | What to do |
|---|---|
| `Docker was not found` or `docker compose failed` | Start Docker. Check that port 55432 is free |
| `permission denied` on `docker.sock` (Linux) | Add yourself to the `docker` group, then sign in again |
| `Port 8080 is already in use` | Stop the other program, or an earlier `local:up` |
| `The local network is not running` | Run `npm run local:up` and leave it running |
| `The seller is already registered` | Continue with `agent:seller`, or `local:reset` to start over |
| `The … agent is not running` | Start it (`npm run agent:…`) before `local:verify` |
| `The --config file cannot be read` | Register that role first (step 4 or 5) |
| `EADDRINUSE` from an agent | That agent is already running, or port 8081/8082 is taken |
| `Verification failed: …` | Check the agent is still running and run `local:verify` again. A challenge lasts 60 minutes and allows five attempts; after that, `local:reset` |
| `negotiation failed: REGISTRY_RATE_LIMITED` | The Registry allows 20 public reads per 10 s. Wait and retry |
| `no counterpart` | The seller is not `ACTIVE` yet: repeat step 6 |
| `EBADENGINE` from `npm ci` | Use Node.js 26.13.1 |

Logs: `.aen-local/registry-api.log` and `.aen-local/registry-worker.log`.

## Check all of it automatically

`./scripts/quickstart-check.sh` runs these commands from a clean state and checks the results; CI runs it. It
refuses to run if you already have local AEN state.

## Next

- [Agents](services/agents/README.md) and [Registry](services/registry/README.md): configuration and commands.
- `npm run demo:local -w services/agents -- …` runs a throwaway journey, including refused replay and
  wrong-key requests ([details](services/agents/README.md#3-local-walkthrough)).
- [Bring your own agent](docs/guides/BRING_YOUR_OWN_AGENT.md): the SDK, the example agents, choosing between
  sellers (`--seller <agentId>`), status and deactivation.
- **Not yet possible:** payments and hosted deployment. See the
  [readiness backlog](docs/architecture/AEN_PUBLIC_RELEASE_READINESS.md).
