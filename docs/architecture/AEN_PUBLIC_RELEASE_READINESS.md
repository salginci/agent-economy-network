# AEN public release readiness audit

**Date:** 2026-12-24. **Audited:** `integration/demo-first-baseline` at `89c992e`.
**Status:** audit and proposals. No application code or specification changed. The backlog awaits approval.

> **Update, 2026-12-24 (M1, approved by the owner):** SEC-1, ONB-1 to ONB-6 and REL-5 are addressed by the
> M1 commit; see [QUICKSTART.md](../../QUICKSTART.md). REL-5's workflow has not yet run on GitHub. ONB-5 covers
> register and verify only (no status or deactivate command). The rest of this audit describes `89c992e`, before
> those changes. SEC-2 and REL-1 remain release blockers.

> **Update, 2026-12-27:** `LICENSE` now holds the full Apache License 2.0 (item 2 below is done). Checks were
> run on macOS and in an Ubuntu 24.04 container (arm64); CI has still not run on GitHub. A
> [load test](../security/SEC2_LOAD_TEST.md) measured SEC-2 and found a further open risk, connection
> exhaustion (T21). SEC-2 stays open.

> **Update, 2026-12-25 (D-068):** developer preview hardening. SEC-2 is reduced further and **stays open**.
> Owner actions still needed before the branch is presented publicly:
> 1. Review and merge into `main`, which is stale.
> 2. ~~`LICENSE` holds only the Apache 2.0 notice.~~ Done on 2026-12-27.
> 3. Enable GitHub private vulnerability reporting.
> 4. Claim the `@aen` npm scope or rename the packages before anything is published.
> 5. Older commits carry a personal email address in public history. History was not rewritten.

> **Update, 2026-12-24 (M2, approved by the owner; D-065, committed):**
>
> - **SEC-2 (public-release blocker, D-066):** reproduced by a test, then bounded. Callers a seller already knows keep communicating during a
>   flood, and the seller's Registry allowance survives. **Still open:** first contact (a new caller, or any
>   caller after a restart or 15 idle minutes) can be blocked by a flood from two or more addresses or from
>   its own. So SEC-2 is mitigated, not closed. Acceptable for a controlled developer preview only (D-066).
> - **COM-1:** a buyer can name a seller or supply its own choice; the default is still the lowest Agent ID,
>   now with the others reported. There is no ranking.
> - **A developer can plug in their own agent** in Node.js: `packages/agent-sdk`, `examples/`,
>   [guide](../guides/BRING_YOUR_OWN_AGENT.md), [protocol and vectors](../protocol/AEN_A2A_PROTOCOL.md). The SDK
>   no longer depends on the Registry (`@aen/protocol` holds the shared code) and installs from locally built
>   tarballs. Nothing is published.
> - **Status and deactivation** commands exist. Key rotation and recovery do not.
> - **SEC-3:** a [threat model](../security/THREAT_MODEL.md) exists; it has had no independent review.
> - **REL-1 is unchanged.** CI has not yet run on GitHub.
>
> **Readiness:** ready for a controlled developer preview once committed and reviewed; not ready to publish.
> Blockers: SEC-2 first contact, REL-1, independent security review, and the P1 items not listed above.

## 1. Executive summary

**AEN is a working, well-tested reference implementation that a new developer cannot yet join by following the
documentation.** It is not ready to publish.

What works, run from a clean clone: install, typecheck, lint, format, 561 Registry and 738 agent tests, the
one-command demo, and the production-profile containers reaching healthy. By hand, a buyer and a seller were
registered, activated, negotiated, and placed, queried and cancelled an order.

What blocks release:

1. The documented registration step fails twice on a clean clone (ONB-1, ONB-2).
2. Generated private keys are not git-ignored (SEC-1).
3. Anyone who can reach a seller can probably stall it without a valid signature (SEC-2, from code).
4. `origin/main` does not contain the signed-request work or container setup (REL-1).
5. A developer cannot plug in their own agent: there is no library, extension point or implementer guide.
6. Onboarding is real only up to a point. Owner sign-in and domain proof are simulated locally, and no real
   path can run on one machine.
7. There are no payments, and no wallet code of any kind.

## 2. Current product capabilities

A Registry (register with a signing key and proof of possession, verify an origin by DNS TXT, serve a
verified Agent Card, discover by skill, deactivate) and two fixed agents: a grocery seller and a
command-driven buyer. Signed A2A requests with replay protection; deterministic price negotiation in USD;
orders with atomic stock changes, query and cancel; an event timeline. Agents act on owner commands and fixed
price rules. There is no model-driven behaviour.

## 3. Developer onboarding assessment

The root README has **no setup instructions**. The path below was assembled from three other documents and
followed as written.

| Step | Result |
|---|---|
| Clone, `npm ci` | Works (7 s with a warm cache). Warns about five unapproved install scripts |
| Start PostgreSQL, migrate, API, worker | Works, with two hand-generated keys pasted into each terminal |
| `register` | **Fails:** `register: failed (Error)`. The template's `../data/` directory does not exist |
| `register` again after `mkdir data` | **Fails** with `404 NOT_FOUND` when `AEN_REGISTRY_PUBLIC_URL` is unset; the documented environment block omits it |
| Configure and start both agents | Works. Unedited `<owner-chosen agent name>` placeholders are accepted and published |
| Activate | Works, but the reader must write `curl` calls from a second document; there is no command |
| Catalog, limits, negotiate, place, status, cancel, seller list | All work |

**Manual, undocumented interventions:** create `data/`; set `AEN_REGISTRY_PUBLIC_URL`; compose the
verification request. Also manual by design: editing four config files and copying IDs between terminals.

**Simulated, so not real onboarding:** owner sign-in (mock principal or test issuer) and domain proof
(Simulated DNS). **Blocked for real use:** a real owner identity provider is not selected, the command-line
tools take a static token with no sign-in or refresh, and real proof needs a public HTTPS domain.

Not run: a real DNS or OIDC provider, the TLS proxy profile, a Node version other than 26.13.1, a second
machine, and two different owners in the manual run (automated tests cover owner separation).

## 4. Readiness matrix

Statuses: **V** implemented and verified, **NV** implemented, not verified, **P** partial, **D** documented
only, **N** not implemented, **B** blocked externally, **NR** not required for the first release.
"Verified" means automated tests or this audit's run, locally.

| Capability | Status | Evidence | Missing / why it matters | Item |
|---|---|---|---|---|
| **A. Onboarding** | | | | |
| README and quickstart | P | `README.md` | No commands; status text stale | ONB-3 |
| Local setup by hand | P | Section 3 | Fails as written | ONB-1, 2 |
| One-command run | V | `npm run demo:local` | Throwaway; cannot add an agent to it | ONB-4 |
| Example agents | P | `services/agents` | Two fixed roles inside the implementation | DEV-1 |
| Registration command | P | `cli/register.ts` | No verify, status or deactivate command; opaque errors | ONB-5 |
| Config templates | P | `config/*.env.example` | Missing directory; placeholders accepted | ONB-1, 6 |
| Troubleshooting | N | None found | Failures say only `failed (Error)` | ONB-5 |
| Clean-clone reproducibility | V | This audit | Build and tests only, not onboarding | |
| **B. Identity** | | | | |
| AEN Agent ID, signing key, PoP | V | `signingKeys.test.ts`, run | | |
| Owner authentication | P | JWT verification; mock principal | No provider, login or refresh | AUTH-1 |
| Origin verification | NV (real DNS) | `dns/txtVerifier.ts`; simulated run | Never proven on a real domain | EXT-1 |
| Identity mapping, Google Agent Identity | D | M3 report | Token never read | ID-1 |
| Other identity providers | D | D-058 | No interface | ID-1 |
| Deactivation and re-registration | V | Demo, tests | New Agent ID each time | |
| Key rotation, recovery, origin change with key | N | `specs/005/tasks.md` | A lost key loses the identity | ID-2 |
| Secure defaults | V | Startup guard; unknown profile means production | Signing keys optional by default | SEC-5 |
| **C. Registry** | | | | |
| Lifecycle, discovery, card verification | V | Tests, run | No periodic re-verification of origins | REG-1 |
| Key history | NV | Migration 008 events table | No read path | NR |
| Rate limits | P | `api/rateLimit.ts` | Fixed in code; 20 reads per 10 s forces demo pauses | REG-2 |
| Owner authorization | V | Security tests | | |
| Migrations | V | Clean database; one down test | No upgrade guidance | OPS-3 |
| Least-privilege database role | P | Grants to `aen_registry_app` | Deployment connects as owner | SEC-4 |
| Backup and recovery | N | None | Also loses replay and order state | OPS-3 |
| **D. A2A** | | | | |
| Signature, replay, target binding, errors | V | `marketAuth.test.ts`, vectors | TLS proxy case (AC-22) not run | |
| Independent SDK check | P | `test/interop/sdkCheck.ts` | SDK as caller; not receiver, not order extension; not in tests or CI | DEV-4 |
| Versioning | P | Extension URIs, tag `aen-a2a-v1` | No compatibility policy | DEV-3 |
| Response trust | P | Server trusted through TLS and origin | Responses and order records are unsigned; no proof of what a seller said | SEC-6 |
| **E. Commerce** | | | | |
| Discovery of a counterpart | P | `personal/discovery.ts` | Takes the first qualifying of 20; no choice, no product search | COM-1 |
| Negotiation, orders, idempotency, concurrency | V | Feature 002/003 suites, run | USD, one product per deal, fixed strategy | DEV-1 |
| Product representation | P | Seller's private catalog | Not discoverable | COM-2 |
| Failure handling | V | Reconciliation and dispute tests | Disputes recorded, not resolved | NR |
| **F. Payments** | | | | |
| Wallets, funding, transfers, authorization, verification, refunds | N | No payment code in `services/*/src` | Roadmap only | PAY-1 |
| Coinbase CDP, Base, USDC, x402, AP2 | D | `README.md`, `docs/protocols/` | Proposed; nothing integrated | PAY-1 |
| Order-payment consistency, provider independence | N | | Must be specified before code | PAY-1 |
| **G. Security** | | | | |
| Private key files | P | Mode 0600, never logged | Committable to Git; unencrypted on disk | SEC-1 |
| Secret management | P | Env files, `init.sh` | No secret store | NR |
| TLS | NV | Optional Caddy profile | Services speak HTTP | EXT-1 |
| Request validation, SSRF guard | V | Schemas, egress policy tests | | |
| Abuse protection on agents | P | 64 KiB body limit | No rate limit; see SEC-2 | SEC-2 |
| Auditability | V | Event records | Local, not tamper-evident | NR |
| Threat model | D | D-055 specification | No current, implementation-level one | SEC-3 |
| Dependencies | V | `npm audit --omit=dev`: 0 | 6 moderate, development only | OPS-5 |
| Secrets in history | V (pattern scan) | 98 commits; only a fake key fixture | No dedicated scanner run | REL-2 |
| **H. Operations** | | | | |
| Health checks | P | Compose checks; `/health` is 404 | Discovery query used as health; worker checks only the database | OPS-1 |
| Logging | V | pino JSON | | |
| Metrics, tracing | N | | | OPS-4 |
| Graceful shutdown | V | Signal handlers; containers exit 0 | | |
| Persistence | P | PostgreSQL, SQLite volumes | No restore procedure | OPS-3 |
| Configuration validation | V | Startup guard, per-process keys | | |
| **I. Ecosystem** | | | | |
| SDK or client library | N | Packages are `private`, no agent exports | The main barrier for developers | DEV-2 |
| Integration guide, external example agent | N | | | DEV-1, 3 |
| API documentation, OpenAPI | P | Registry contract lints (3 warnings) | Spread across spec folders | DEV-3 |
| Extensibility | N | Skill, card and strategy hard-coded | | DEV-2 |
| **J. Public repository** | | | | |
| License | P | Apache-2.0 `LICENSE`, "AEN contributors" | Owner to confirm; no NOTICE or third-party review | REL-3 |
| CONTRIBUTING | P | Principles only | No build or test steps | REL-4 |
| SECURITY policy, CI | N | No `SECURITY.md`, no `.github/` | | REL-4, 5 |
| Releases and versioning | N | Version `0.0.0` | | REL-6 |
| History and hygiene | P | No keys, databases or `.env` files tracked | Author email in 191 commit author/committer fields | REL-2 |
| Published branch | P | `origin/main` at `1a892b5` | Lacks this work | REL-1 |
| Cloud deployment | NR | Section 10 | | |

## 5. Gaps that need explanation

**SEC-1.** Files created at `services/agents/data/*.pem`, `services/agents/*.key` and `*.pem` in the root all
appear as untracked in a clean clone. The register template writes keys inside the repository.

**SEC-2 (read from code, not reproduced).** `market/auth.ts` fetches the caller's key from the Registry before
verifying the signature, because it must. A request with any Agent ID, a fresh time, the right target and a
correct digest triggers that lookup. The Registry limits lookups per client address
(`key_resolution_ip`: 300 per 10 s), and that address is the seller's. Flooding the seller can use up its
budget, after which genuine requests get 503. The D-055 per-bucket limits (AC-28) were deferred.

**COM-1.** `discoverCounterpart` asks for agents with the negotiation skill and takes the first that
qualifies. `negotiate` has no seller option. In an open Registry, whoever sorts first receives every buyer.

**Buyers need a public origin.** Even a client-only agent must serve a card at a domain it controls before it
can sign. This follows the current design; it must be stated plainly, and changing it is an owner decision.

## 6. Public-release acceptance criteria (proposed)

**Decision required first: what may the first release simulate?** Proposal: publish a **local developer
release**, where owner sign-in and DNS proof are simulated and labelled, and real onboarding is verified at
the deployment stage. Requiring real onboarding now needs a domain and an identity provider, which conflicts
with deferring deployment.

### Journey 1: a developer joins AEN

1. From the root README only, on a clean clone, start a local network with one command that stays running.
2. Create a new agent from an example outside `services/*/src`, in documented commands, without editing
   implementation files or hand-writing HTTP requests.
3. Generate its key, register, prove its origin and reach `ACTIVE`; see its card and find it by discovery.
4. Every failure names its cause and next step.
5. CI runs this journey from a clean checkout.

### Journey 2: two agents transact

1. Two agents with separate owners, configs, keys and stores.
2. The buyer finds sellers and chooses one explicitly.
3. They negotiate, order, query and cancel; stock is correct and the timeline shows it.
4. Negative cases are refused with no state change: replay, altered body, wrong key, deactivated caller,
   another owner.
5. At least one side is written against the documented protocol, not the AEN modules.

### Minimum security conditions

No key or secret can be committed by following the docs; simulated modes are refused in production profiles
and visibly labelled; unsigned traffic cannot deny service to valid callers (or the limit is documented);
`SECURITY.md` and a short threat model exist; dependency and secret scans run in CI; no payment capability is
claimed.

### Google-hosted demo (later, not this release)

Google Agent Identity stays **mandatory** (D-058): a mapped agent without a valid token is refused. Agents
with no mapping use `AEN-Signature` alone, so AEN stays provider-independent.

## 7. Prioritized backlog

Size: S small, M medium, L large. Items that change behaviour need the Spec Kit stages first.

### P0: blockers

| ID | Finding and evidence | Impact | Depends | Done when | Size | Milestone |
|---|---|---|---|---|---|---|
| SEC-1 | Keys not ignored (section 5) | A developer publishes their identity key | | Key patterns ignored; default key location documented; check proves it | S | R1 |
| ONB-1 | Missing `data/` breaks `register` | Journey 1 stops | | Directory created with safe mode; error names the path | S | R1 |
| ONB-2 | `AEN_REGISTRY_PUBLIC_URL` undocumented | Journey 1 stops with a misleading 404 | | In docs and templates; a keyed request without it explains why | S | R1 |
| SEC-2 | Key-lookup exhaustion (section 5) | One caller can stall a seller | Reproduce first | Reproduced by a test, then bounded; valid callers still served | M | R2 |
| REL-1 | `origin/main` is stale | The public sees an older product | R1–R3 | Owner-approved merge to `main` | S | R4 |

### P1: required for a credible release

| ID | Finding and evidence | Impact | Depends | Done when | Size | Milestone |
|---|---|---|---|---|---|---|
| ONB-3 | No quickstart; README, `TODO.md`, `specs/README.md` stale; README reads as if USDC transfers are part of what is live | Readers cannot start or are misled | ONB-1, 2 | Quickstart at the top; each capability marked built, simulated or planned | S | R1 |
| ONB-4 | No persistent one-command network | Three terminals and pasted keys | ONB-1, 2 | `up` and `down` commands; keys generated; stays running | M | R1 |
| ONB-5 | No verify/status/deactivate command; opaque errors | Hand-written `curl`; guessing | | Commands exist; errors state cause | M | R1 |
| REL-5 | No CI | Regressions and broken docs go unseen | | Checks, tests, demo and scans on each pull request | M | R1 |
| COM-1 | Cannot choose a seller | Journey 2 fails with three or more agents | Spec 002 change | List sellers, pick by ID; paging | M | R2 |
| DEV-1 | No example of your own agent | The main promise is unmet | DEV-2 | An example seller outside the services completes Journey 2 | M | R2 |
| DEV-2 | No reusable library | Developers must copy internals | COM-1 decision | Small package: register, sign, verify, discover | L | R2 |
| DEV-3 | No implementer or versioning guide | Other languages cannot interoperate reliably | | One document for the implemented profile with test vectors; compatibility policy | M | R2 |
| SEC-3 | No current threat model | Users cannot judge risk | SEC-2 | Short document: trust boundaries, what is not protected | S | R3 |
| REL-2 | Personal email in history; scan was pattern-only | Cannot be undone after publication | Owner decision | Decision recorded; scanner run clean | S | R3 |
| REL-3 | License and attribution unconfirmed | Legal uncertainty | Owner decision | Holder confirmed; vendored data and templates attributed | S | R3 |
| REL-4 | No `SECURITY.md`; thin CONTRIBUTING | No safe way to report or contribute | REL-3 | Both written; contribution terms chosen | S | R3 |

### P2: important improvements

| ID | Finding and evidence | Impact | Depends | Done when | Size | Milestone |
|---|---|---|---|---|---|---|
| ID-1 | Token verification not implemented (M3 report) | Required for the hosted demo | Mapping decision; GKE proof at deployment | Verifier interface and tests with a fake issuer | L | R5 |
| AUTH-1 | Static owner token | Unusable with a real provider | Provider decision | Sign-in and refresh with one provider | M | R5 |
| OPS-1 | No health or readiness endpoints | Weak monitoring | | Endpoints for API, worker and agents | S | R3 |
| SEC-4 | Services connect as database owner | Append-only guarantee not enforced | | Separate app and migration roles in compose | S | R3 |
| SEC-5 | Signing keys optional by default | Keyless agents can register | | Default decided | S | R3 |
| ONB-6 | Placeholder names accepted | Junk in discovery | | Refused at startup | S | R1 |
| REG-2 | Rate limits not configurable | Demo pauses; hard to tune | | Configurable with safe defaults | S | R2 |
| OPS-3 | No backup, restore or upgrade guide | Data and replay state loss | | Restore exercised once and documented | M | R5 |
| DEV-4 | SDK check partial and manual | Interoperability may drift | REL-5 | Both directions and orders, in CI | M | R3 |
| OPS-5 | Six moderate development advisories | Noise | | Updated or recorded | S | R3 |
| REL-6 | No versioning or changelog | Users cannot track changes | | Scheme and first tag | S | R4 |

### P3: future

| ID | Item | Depends | Size |
|---|---|---|---|
| PAY-1 | Wallet and payments: specify ownership, deterministic spending limits, order-payment consistency, refunds and a provider adapter, then testnet only | Stable Journey 2; owner decisions | L |
| COM-2 | Discoverable products and services | COM-1 | L |
| ID-2 | Key rotation, recovery, signed origin change (D-055 to D-063) | | L |
| SEC-6 | Signed responses or order receipts | Before payments | M |
| REG-1 | Periodic origin re-verification | | M |
| OPS-4 | Metrics and tracing | OPS-1 | M |

## 8. Dependency map

```
SEC-1, ONB-1, ONB-2 ─► ONB-3, ONB-4, ONB-5 ─► REL-5 (CI runs Journey 1)
COM-1 ─► DEV-2 ─► DEV-1, DEV-3 ─► Journey 2 with an external agent
SEC-2 ─► SEC-3
REL-2, REL-3 ─► REL-4 ─► REL-1 ─► publication
Journey 2 stable ─► SEC-6 ─► PAY-1
mapping decision ─► ID-1 ─► GKE validation and deployment
```

## 9. Milestones

| Milestone | Outcome | Items |
|---|---|---|
| R1: clone and run | A stranger starts a network and registers an agent, checked by CI | SEC-1, ONB-1–6, REL-5 |
| R2: bring your own agent | Their own agent trades with another | SEC-2, COM-1, DEV-1–3, REG-2 |
| R3: safe to publish | Policies, threat model, hygiene | SEC-3–5, REL-2–4, OPS-1, OPS-5, DEV-4 |
| R4: publish | Merge to `main`, tag, make public | REL-1, REL-6 |
| R5: hosted readiness | Local work before deployment | ID-1, AUTH-1, OPS-3 |
| Later | Payments and lifecycle | P3 |

**Owner decisions:** whether the first release may simulate sign-in and DNS (section 6); whether payments are
outside it (proposed: yes); license holder and contribution terms; author email in history; whether buyers
must keep a public origin; whether to check in agent tooling (`.claude`, `.agents`, `.specify`, `AGENTS.md`,
`CLAUDE.md`).

## 10. Deferred cloud deployment work

GKE validation of Google Agent Identity (M3 report, phase 0); cloud infrastructure; public domains and
certificates; real DNS proof (EXT-1); a hosted owner identity provider; secret store, managed database and
backups; cross-cloud end-to-end test with a non-Google seller. Nothing was deployed or provisioned.

## How this was checked

A local clone of `89c992e` in an empty directory: `npm ci`; `typecheck`, `lint`, `format:check` and `test`
in both services; `lint:openapi`; `npm audit`; `demo:local`; the manual walkthrough with a separate compose
project; `hosting/local` up and healthy; a pattern scan of all history; code reading for the rest. Temporary
containers and volumes were removed. Repository visibility on GitHub was not checked.
