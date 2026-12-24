# Feature Specification: Independent Agent Hosting & Live Connectivity

**Feature ID:** 004
**Feature Directory:** `specs/004-independent-agent-hosting`
**Feature Branch:** `feature/004-independent-agent-hosting`
**Created:** 2026-12-18
**Status:** Draft — specified and refined. Approved: OD-2 (D-054, signed requests; architectural direction,
not implemented), its delivery in a prerequisite feature (D-055), OD-7 and the LIVE demonstration target (§2,
D-053). The prerequisite's A2A v1.0.1 pre-planning gate is passed for the tested Python SDK (D-057). Approved direction (D-058,
not implemented): `AEN-Signature` baseline, Google Agent Identity for the initial demo, live card bootstrap.
Approved, not implemented (D-059 to D-062): a signing key at registration, key-authorized origin changes and
recovery eligibility.
Ten decisions are open: OD-1, OD-3 (`[NEEDS CLARIFICATION]`), OD-4, OD-5 (proposals), OD-6, OD-8 (proposed
decisions), OD-9 to OD-12 (Google identity). No plan, tasks or code
exist yet.
**Priority:** P0 (the "independently operated infrastructure" milestone of the demonstration roadmap)
**Depends on:**
- Feature 001 — Agent Registration & Discovery (merged).
- Feature 002 — A2A Agent Interaction & Negotiation (merged).
- Feature 003 — Order Management (merged; `main` at `1a892b5`).
- Prerequisite Identity & Security feature delivering Direct Signed Requests (D-055; approved, **not yet
  numbered or implemented**; [draft specification](../identity-security/D-055-direct-signed-requests-technical-specification.md), not yet a baseline). Required before Feature 004
  implementation.

Their capabilities are reused, not recreated.

**Input:** User description: "Feature 004 — Independent Agent Hosting & Live Connectivity: evolve AEN
from a locally verified demonstration into a network where independently operated agents communicate
over real internet-accessible endpoints. Independent deployment of Personal Agent and Market Agent;
real HTTPS origins and public A2A endpoints; real DNS TXT ownership verification through the existing
Registry; real OIDC owner authentication; remote agent-to-agent authentication and token trust;
remote Agent Card retrieval and validation; Registry-based discovery of independently hosted agents;
end-to-end remote negotiation, order placement, status and cancellation; a clear separation between
LIVE, SIMULATED and test-only behaviour. Cloud-agnostic; agents independently owned; the Registry stays
the technical identity and discovery authority and never relays A2A messages; no new services, brokers
or infrastructure unless justified; no payment, settlement, wallets, AP2, x402, MCP or blockchain;
physical fulfillment stays SIMULATED; no production credentials, real funds or cloud resources are
created during specification."

---

## 1. Problem statement

Features 001–003 are complete and verified, but only on one machine. Every process runs on loopback,
ownership proof is simulated, the owner is a mock principal or a test credential, the agent-token
issuer is a local process, and every URL is `http://localhost`. That is a faithful reference
implementation, but it does not show that **independently operated agents can find, trust and do
business with each other across the internet**, which is the core claim of the project (D-001, D-004).

The roadmap item "Demonstrate separately hosted agent endpoints on independently operated
infrastructure" (`TODO.md`, Phase 1) is still open, and the final LIVE demonstration has two
owner-recorded prerequisites that are not yet met: real owner OIDC identity and real HTTPS hosting, in
addition to real DNS TXT ownership verification (D-042, C-016).

This feature closes that gap. It is about **hosting, trust and connectivity**, not new commerce
behaviour: negotiation (Feature 002) and orders (Feature 003) are reused unchanged and must work the
same way across real network boundaries.

### What exists today (verified in the repository)

| Link in the chain | Local demonstration today | Production-like capability already in the code |
|---|---|---|
| Owner identity | Mock principal (`mock.<base64url>`), local/test profiles only | Registry verifies OIDC JWTs: issuer allowlist, one audience, **one JWKS URL**, asymmetric algorithms only (`auth/principal.ts`, `main.ts`) |
| DNS ownership proof | Simulated DNS (in-memory, Unix socket seeding, labelled `SIMULATED`) | Registry worker already has a live TXT resolver (`dns/txtVerifier.ts`), never exercised against a real domain |
| Agent origin | `http://localhost:<port>` | Registry normalises production origins to `https://<hostname>`, port 443 only; eligibility rules reject single-label, special-use and `.internal` names (D-013) |
| Agent Card retrieval | Loopback fetch | SSRF-safe pinned egress that validates and pins globally reachable addresses (D-014, D-026) |
| Agent-to-agent token | Local issuer process, ES256, **in-memory key, new key on every restart**, owner credential forwarded to the Registry (D-036) | Market Agent verifies through `createRemoteJWKSet` against **one** configured issuer URL, over SSRF-safe egress |
| Transport | Plain HTTP on loopback | Agent configuration already refuses `http://` outside local/test profiles and refuses local-development switches in production-like profiles (D-043) |
| Registry deployment | Docker PostgreSQL on loopback, `tsx` start | **No production start command, packaging or deployment method** (Registry README §10: out of scope in Feature 001) |
| Owner credential for CLIs | A static value in a `0600` config file (`AEN_OWNER_CREDENTIAL`) | Real OIDC access tokens expire; no refresh or login flow exists |

The table shows that most security-critical logic is already production-shaped. The gaps are the
**operational links**: something must be hosted, named, certified and connected, and the trust anchors
(an OIDC provider and an agent authentication mechanism) must be chosen and operated by someone.

*Approved target versus implemented today:* the table describes the code at `1a892b5`, where agents
authenticate with the D-036 Bearer JWT. The approved target is signed requests without a token issuer
(OD-2, D-054). **It is not implemented**, and the Feature 002 contracts are unchanged.

### Long-term architectural objectives (owner direction, 2026-12-19)

1. **GDE demonstration, Google-first:** use Google Cloud services as far as practical to demonstrate
   Google's agent ecosystem (Agent Registry, Agent Identity, Agent Gateway, Gemini / Vertex AI / ADK,
   Cloud Run / GKE, Cloud SQL, Pub/Sub, Secret Manager, BigQuery, Firebase Authentication / Identity
   Platform), each judged by its actual capabilities and limitations (§15).
2. **Open infrastructure that Last City can build on:** AEN remains an open, provider-independent agent
   economy infrastructure project whose identity, discovery, communication, commerce and economy
   capabilities can serve as the technical foundation for Last City. Last City is a separate product with
   its own game engine, rules, authoritative state and real-time infrastructure (§14). The objective is
   architectural compatibility; it neither implements Last City in AEN nor turns AEN into a commercial
   game product (D-001).

**Principle:** Google-first implementation, provider-independent AEN core. AEN MUST NOT depend on
Google-only business contracts or agent communication protocols. These objectives guide choices; they
do not add Google integrations or Last City features to Feature 004, **except Google Agent Identity, which
D-058 makes part of the initial demonstration**.

## 2. Goals

1. Two or more agents run on **separate hosts, behind real HTTPS origins** (who operates them is OD-3)
   and complete the Feature 002–003 flow end to end with no shared filesystem, database, process or
   loopback network.
2. Each agent's origin ownership is proven by a **real DNS TXT record** through the existing Registry,
   and the Registry labels that proof `LIVE`.
3. Owners authenticate to the Registry with a **real OIDC identity**, not a mock principal.
4. The Market Agent accepts a remote Personal Agent only through a **documented, configured
   authentication and identity-binding mechanism** (OD-2: signed requests, D-054), and rejects every other caller.
5. A Personal Agent discovers a Market Agent **only through the Registry** and validates its **live,
   remotely fetched Agent Card** before sending anything.
6. Claims are **honest and separated**: operation truth labels keep their Feature 001–003 meaning, and
   a separate deployment evidence status states what was actually shown across independently hosted
   agents. Configuration or readiness alone is never reported as demonstrated connectivity (§4).
7. A third party can **repeat the demonstration** from documentation, and the evidence of a run is
   exportable and checkable.
8. The same AEN agent artifacts can be deployed in Google-managed infrastructure and in independently
   operated environments, within the selected deployment model (US8).

### LIVE demonstration target (approved by the owner 2026-12-22; D-053)

The full LIVE demonstration is the existing buyer-to-seller journey across two hosting environments of two
providers. It is not a connectivity smoke test.

| Environment | Runs | Acts for |
|---|---|---|
| Primary Google Cloud | The Personal Agent | The buyer's owner |
| External, non-Google, independently operated | The Market Agent | An independently hosted seller with its own catalog, prices and stock |

In one demonstration run: (1) the Personal Agent discovers the external Market Agent through the Registry;
(2) it communicates with it over remote A2A; (3) they negotiate with offers and at least one counteroffer
(Feature 002) to `AGREED`; (4) an order is placed; (5) its status is retrieved; (6) it is cancelled
(Feature 003); (7) the evidence shows that the buyer-to-seller operations crossed the Google Cloud /
external hosting boundary. SC-004 and SC-011 measure it.

One Market Agent and one Personal Agent are sufficient. No Supplier Agent, second Personal Agent,
multi-seller discovery, seller comparison, automatic product search or selection, or fallback between
sellers is required or added. Payment, AP2, x402, USDC settlement, supplier procurement and fulfillment
implementation remain future capabilities. Feature 001–003 contracts and agent behaviour are unchanged by D-053 itself; the amendments of D-055 and D-058
apply, as does D-060's change to registration and origin change.

**Identity and security in the demonstration (D-058).** The Personal Agent runs with Google Agent Identity,
mapped to its AEN Agent ID. It checks the Market Agent's live Agent Card before each message and signs each
request with `AEN-Signature`. The Market Agent verifies the signature and the Google identity and that both
belong to one AEN agent. The run and its evidence show this visibly.

**Environment independence is not operator independence.** Where this specification calls the external
environment "independently operated", it requires independent infrastructure: not part of the primary Google
Cloud environment, separately hosted and administered, sharing no host, filesystem, database, process space
or loopback network. It does **not** say that a different person must operate it; that stays open (OD-3).

**Discovery is not product search.** Registry discovery finds agents that advertise a skill. It does not
search or compare products or sellers.

#### Run preconditions

These follow from unchanged Feature 001–003 behaviour. The operator checks them before a run, and the
runbook documents them (FR-037).

*Seller selection.* The Registry lists `ACTIVE` agents with the negotiation skill in ascending Agent ID order,
which follows registration time, not activation time. The Personal Agent takes the first one with a
qualifying interface and tries no other.

1. The intended external Market Agent is `ACTIVE` with a `LIVE` proof, reachable, and the first qualifying
   candidate. The operator confirms this with the existing public discovery query for the skill
   (`GET /v1/agents?skillId=grocery-price-negotiation`), and the run evidence shows that the counterpart
   discovered was that Agent ID.
2. The simplest way to hold this is that it is the only `ACTIVE` agent advertising the skill. Agents
   registered after it sort after it; one registered before it, even if activated later, would take
   precedence.
3. **Repeatability:** successive runs reuse the same registration, Agent ID and store; restarting or
   redeploying keeps them (FR-041, FR-043). Deactivation is permanent: a replacement registration gets a new,
   later Agent ID, and any other qualifying `ACTIVE` agent would then be selected first.

*Commerce data.* These are the owners' own real values, set with the existing commands; none is shipped.

4. The product exists in the seller's catalog and is not removed; the buyer's owner knows its product ID and
   has set limits for it.
5. **floor price ≤ buyer target < list price** (the maximum is at or above the target, as existing validation
   requires). Under the Feature 002 rules the quote at list price is then above the target, the buyer counters
   once at its target, and the seller accepts: one counteroffer, then `AGREED`. Prices and limits are not
   changed during the run.
6. Stock is at least the ordered quantity when the order is placed. The order is placed within 24 hours of
   agreement and cancelled while `PLACED`.

### Non-goals

- Payment, settlement, wallets, AP2, x402, MCP and blockchain (D-005, D-006 stay future work).
- Real fulfillment: physical delivery remains `SIMULATED` (D-008, C-016).
- A hosted multi-tenant AEN platform, user management, billing or commercial operation.
- High availability, autoscaling, disaster recovery and production compliance.
- Kubernetes, Terraform or any cloud-specific infrastructure-as-code; deployment automation of any
  kind unless the owner approves it for a stated demonstration reason (see §11).
- New negotiation or order behaviour, new commerce data, and A2A extensions beyond the signed-request
  extension of D-056.
- Relaying, proxying or storing A2A messages in the Registry.
- Google Agent Registry synchronization, Agent Gateway, Gemini reasoning, ADK integration, Pub/Sub or
  BigQuery analytics.
- A persistence adapter (including PostgreSQL for agents) and any Last City feature.

## 3. Actors and responsibilities

| Actor | Responsibility in this feature |
|---|---|
| **Buyer owner** | A human who operates a Personal Agent. Authenticates to the Registry with a real OIDC identity. Controls the DNS name under which the Personal Agent is registered. |
| **Seller owner** | A human who operates a Market Agent. Owns a DNS name, serves HTTPS, publishes the Agent Card, proves control with a DNS TXT record. |
| **Personal Agent** | Buyer client. Client-only for A2A: no inbound A2A listener; outbound HTTPS to the Registry, the token source (if any) and the Market Agent. It must be `ACTIVE` in the Registry, so its own eligible hostname must serve its Agent Card over HTTPS and carry the DNS TXT proof. |
| **Market Agent** | Seller agent. The only agent that needs a **public inbound A2A endpoint**. |
| **Registry** | Technical identity and discovery authority (D-003, D-011). Needs a public HTTPS API for owners and agents, and **outbound** access to fetch Agent Cards and read DNS TXT records. Never carries A2A traffic. |
| **Token issuer** | Exists today (D-036): issues short-lived agent tokens after the Registry confirms the caller's owner and that the agent is ACTIVE. It is **not a component of the approved target** (OD-2, D-054). |
| **OIDC provider** | External identity provider that authenticates owners. Which one is decision **OD-1**. |
| **DNS and certificate authorities** | Existing internet infrastructure. Who owns the names and certificates is decision **OD-3**. |

Minimum topology of the approved target: **Registry (public HTTPS)**, holding the agents' public key
bindings, **Market Agent (public HTTPS at its own hostname)**, and a **Personal Agent with outbound access
whose Agent Card is served over HTTPS at its own hostname**. No token issuer is required (D-054). The code
at `1a892b5` still needs the D-036 issuer. The OIDC provider is an external dependency.

*Correction of an earlier draft:* Feature 002 issues a token only to a caller that is `ACTIVE`
(D-036), and Feature 001 activates an agent only after DNS and Agent Card verification. The Personal
Agent therefore needs a verified origin. Removing that need would change Feature 001 or 002 and is not
proposed here.

### Identity concepts (kept separate)

| Concept | What it identifies | Current or candidate source |
|---|---|---|
| Human owner identity | The person who owns an agent in the Registry | OIDC `(issuer, subject)`; provider is OD-1 |
| Workload identity | A running deployment on some infrastructure | Provider-specific. Initial demo: Google Agent Identity (SPIFFE-based) for the Google Cloud-hosted agent (D-058). Other providers through their own trust profiles |
| Canonical AEN Agent identity | The agent in AEN's domain model | AEN Agent ID, assigned and controlled by the AEN Registry only |
| A2A request authentication | The caller of one request | Approved: request signature under a key the Registry binds to the AEN Agent ID (OD-2, D-054). Implemented today: short-lived agent token (D-036) |

None of these substitutes for another. A workload principal can change when a workload is recreated;
the AEN Agent ID does not.

## Clarifications

### Session 2026-12-18 (specification stage)

No owner decisions have been taken for Feature 004 yet. The inherited decisions below are binding and
are **not** reopened:

- D-042 / C-016: the final LIVE demonstration requires real DNS TXT verification, real HTTPS endpoints
  and real owner OIDC identity. Simulated DNS and `http://localhost` are development-only and visibly
  labelled. Feature 001's historical `SIMULATED` evidence is never relabelled.
- D-004: agent runtimes are cloud-agnostic; platform services may use a chosen cloud, but no agent may
  be required to run there.
- D-012 to D-015: owner-triggered verification, origin normalisation (HTTPS, port 443, eligible
  hostname), SSRF-safe fetching, and the rule that every Agent Card interface URL uses the verified
  hostname.
- D-036, D-044: tokens are 300-second ES256 JWTs bound to the caller and to the Market Agent as
  audience; the Market Agent trusts exactly one configured issuer URL.
- D-043: isolated per-process configuration, `0600` files for owner credentials, no secrets in source.
- D-052: a live Agent Card check precedes every order message.

*Note (2026-12-22):* D-054 later approved signed requests as the target mechanism. D-036 and D-044 still
describe the implemented mechanism and have not been amended.

Open decisions are in §12. They are **proposals, not decisions**, until the owner answers.

### Session 2026-12-19 (specification refinement)

The owner supplied the architectural objectives (§1), inherited Last City constraints (§14) and research
findings from a separate architecture alignment and verification conversation (§15). No OD decision was
taken, and D-001 to D-052 are unchanged.

### Session 2026-12-22 (final refinement)

OD-8 (same-origin workload identity rebinding) is recorded as an open decision. The owner recommends
deferring it to a future identity lifecycle/security feature, and asked for FR-041 and SC-019 to state the
Feature 004 boundary on that basis. The deferral is **not yet approved**; OD-1 to OD-8 all remain
unresolved.

The owner then widened the proposed OD-8 deferral to two concerns: same-origin rebinding with its owner
authorization, and caller-side verification of remote endpoint identity continuity. OD-8 stays unresolved.

### Session 2026-12-24 (reconciliation with D-055 and D-059 to D-062)

- Signing-key rotation and recovery, open in the earlier sessions below, are defined in the
  [D-055 specification](../identity-security/D-055-direct-signed-requests-technical-specification.md). D-059 to D-062 add the registration, origin-change and recovery rules applied in
  FR-007 and FR-041. The earlier session records are kept as written. OD-8 stays unresolved.

### Session 2026-12-22 (identity baseline, demo identity and card bootstrap; D-058)

- Q: What authenticates agents? → A: `AEN-Signature` (RFC 9421) is the universal baseline.
- Q: What is the initial demo's identity integration? → A: Google Agent Identity, centrally and visibly;
  other providers stay possible through explicit trust profiles.
- Q: Is the live Agent Card checked before negotiation messages too? → A: yes, before every outgoing A2A
  message, with no cache and no fallback.

### Session 2026-12-22 (owner decision review)

- **OD-7 approved, option A:** the LIVE demonstration MUST include a non-Google participant (§12, FR-040,
  SC-011). Google Cloud stays the primary GDE environment. OD-1 to OD-6 and OD-8 remain unresolved.
- **LIVE demonstration target approved (§2, D-053):** the complete buyer-to-seller journey, with the
  Personal Agent in Google Cloud and the Market Agent in an external non-Google environment. This fixes the
  roles that the OD-7 approval had left open. OD-1 to OD-6 and OD-8 remain unresolved, including OD-5's
  other items and whether the external operator must be a different person (OD-3).
- **OD-2 approved, option D (D-054):** direct signed requests under an AEN-specific RFC 9421 profile; no
  mandatory token issuer. This approves the architectural direction only. Still open: whether a prerequisite
  feature amends Features 001 and 002; owner-authorized key rotation and recovery (OD-8); whether the
  Registry operator is accepted as root of trust for the LIVE demonstration; OD-1; OD-3.
- **Prerequisite feature approved (D-055):** a separate Identity & Security feature delivers Direct Signed
  Requests before Feature 004 implementation, with limited amendments to Features 001–003. A2A v1.0.1
  compatibility is a mandatory pre-planning gate. One active key per agent, with proof of possession. Key
  rotation and recovery must be decided before that feature is clarified. Root of trust, OD-1, OD-3 and OD-8
  stay open.
- **Discovery contract approved in principle (D-056)** for the prerequisite feature: a required versioned
  A2A extension (authoritative) and an `AEN-Signature` HTTP authentication scheme in the card's security
  fields; RFC 9421 for signing; -32008 then 401 with `WWW-Authenticate` and `Accept-Signature`. The A2A
  compatibility gate had not been passed when this was approved.
- **A2A pre-planning gate PASSED (D-057):** bidirectional interoperability of the D-056 design was demonstrated
  with the independent Python SDK (`a2a-sdk` 1.4.1); this is not a claim about other A2A implementations.
  Nothing is implemented. For the future implementation, `AEN-Signature` is compared case-insensitively and
  duplicate `Authorization` headers are rejected. Whether the signature must cover `Authorization` is open.

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 — A seller owner hosts a Market Agent on a real HTTPS origin and proves ownership (Priority: P1)

A seller owner who controls a real domain name runs a Market Agent on their own infrastructure behind
HTTPS. They register the agent with the Registry using their real OIDC identity, a public signing key and a
proof of possession (D-060), publish the DNS TXT
challenge the Registry gives them, and request verification. The Registry reads the **real** TXT
record, fetches the **real** Agent Card over HTTPS, and activates the agent with a `LIVE` ownership
label.

**Why this priority**: Nothing else is LIVE until an agent exists at a real, verified origin. It is
also the first link where Feature 001's real-network code paths run for the first time.

**Independent Test**: With one real hostname, one real OIDC owner and a Market Agent behind HTTPS, the
agent becomes `ACTIVE` with a `LIVE` proof label, and discovery returns it. No Personal Agent is needed.

**Acceptance Scenarios**:

1. **Given** a seller owner with a real eligible hostname and an HTTPS Market Agent serving its Agent
   Card, **When** they register with a signing key and proof, publish the TXT record and request verification, **Then** the agent
   becomes `ACTIVE`, the verification attempt records a `LIVE` proof, and the Agent Card interface URLs
   use the verified hostname (D-015).
2. **Given** the TXT record is missing or wrong, **When** verification runs, **Then** the attempt fails
   with the existing DNS failure reason, the agent does not become discoverable, and nothing is labelled
   `LIVE`.
3. **Given** the certificate is invalid, expired, self-signed or for another name, **When** the Registry
   fetches the card, **Then** verification fails closed and no trust exception is available in a
   production-like profile.
4. **Given** the owner presents a mock principal, a token from a non-allowlisted issuer, or a token for
   another audience, **When** they call the Registry in a production-like profile, **Then** the call is
   rejected with the same uniform 401 as today.

---

### User Story 2 — A buyer discovers a remote Market Agent only through the Registry and validates its live card (Priority: P1)

A buyer owner runs a Personal Agent on a different machine and network from both the Registry and the
Market Agent. The Personal Agent finds the seller through Registry discovery, re-checks that it is
`ACTIVE`, fetches the seller's **live** Agent Card over the internet, and confirms it advertises the
required negotiation and order extensions before sending any message.

**Why this priority**: Discovery and card validation are the buyer's only basis for trust in an
endpoint it has never met. They must work across a real network, with real latency and failures.

**Independent Test**: A Personal Agent on a separate host discovers the seller, passes the live card
check and reports the seller's identity, origin and proof label, without sending a business message.

**Acceptance Scenarios**:

1. **Given** an `ACTIVE` seller with a `LIVE` proof, **When** the buyer runs discovery, **Then** the
   result shows the seller's AEN Agent ID, verified origin and proof label, and the buyer's later
   interactions use the endpoint the Registry selected, never one taken from a message.
2. **Given** the seller's live card no longer advertises a required extension, or its interface URL no
   longer matches the verified hostname, **When** the buyer checks it, **Then** the buyer refuses to send
   and reports why (D-052 behaviour, now over the network).
3. **Given** the seller is `DEACTIVATED` or unreachable, **When** the buyer tries to interact, **Then**
   nothing is sent and the reason is reported (Feature 002/003 prerequisite behaviour).
4. **Given** the seller's DNS name resolves to a private, loopback, link-local or otherwise
   non-global address, **When** any agent or the Registry fetches from it, **Then** the fetch is refused
   by the existing SSRF-safe egress (D-014).

---

### User Story 3 — Remote agents authenticate each other through an explicit trust relationship (Priority: P1)

The Market Agent accepts only callers that authenticate through the **configured mechanism** (OD-2, D-054) and
are bound to a canonical AEN Agent ID, and rejects everything else. The Registry never relays a message,
and the way trust is established is documented and observable.

**Why this priority**: Today the issuer is a local process the Market Agent trusts by loopback URL. On
the internet, who may speak to whom is the core security property of the whole network.

**Independent Test**: A remote Personal Agent authenticates and negotiates with the Market Agent; a
caller with no credential, or an invalid, expired, untrusted or wrongly bound one, is rejected, and each
rejection is observable.

**Acceptance Scenarios**:

1. **Given** the mechanism selected by OD-2, **When** an authorized remote Personal Agent calls the Market
   Agent, **Then** the call is authenticated, the caller's AEN Agent ID comes only from the authenticated
   binding, and the interaction proceeds as in Feature 002.
2. **Given** a credential or request that is expired, not yet valid, unverifiable, from an untrusted
   source, meant for a different audience or bound to a different agent, **When** it is presented,
   **Then** the Market Agent rejects it with the existing authentication error and records no state change.
3. **Given** keys or credentials rotate or a component restarts, **When** callers retry, **Then** new
   credentials are accepted and the documented bounded window for older ones holds (no revocation
   guarantee is claimed unless the mechanism provides it).
4. **Given** a dependency needed to authenticate is unreachable, **When** an interaction needs it,
   **Then** it fails closed with a clear reason and no state changes.

---

### User Story 4 — End-to-end remote negotiation, order, status and cancellation (Priority: P1)

Across independently hosted agents, a buyer completes the full Feature 002–003 journey: discover,
negotiate to an agreement, place an order, read its status, and cancel it. The seller's stock changes
exactly as it did locally, and the timeline on both sides shows the interaction with correct labels.

**Why this priority**: This is the milestone's proof. It shows that nothing in Features 002–003 silently
depended on loopback.

**Independent Test**: The quickstart scenario of Feature 003 is re-run with the Registry, Market
Agent and Personal Agent on separate hosts; the observable results match the loopback results, and the
seller's stock goes N → N−q → N. In the LIVE demonstration the Personal Agent is in Google Cloud and the
Market Agent is external (§2).

**Acceptance Scenarios**:

1. **Given** the full remote setup, **When** the buyer negotiates, places an order, queries status and
   cancels it, **Then** every step succeeds with the same results and error semantics as on loopback,
   and no order is ever shown as paid.
2. **Given** a network interruption after the seller processed an order but before the buyer saw the
   answer, **When** the buyer runs `order status`, **Then** the existing D-051 reconciliation resolves
   it with no duplicate order and no double stock change, over the real network.
3. **Given** the buyer's and seller's clocks differ by a realistic amount, **When** tokens, offers and
   the order window are evaluated, **Then** the documented tolerances hold and a skew beyond them fails
   closed with an explicit reason.
4. **Given** two buyers on different networks order the last unit concurrently, **When** both requests
   arrive, **Then** exactly one succeeds (Feature 003 concurrency guarantee, observed over the network).
   This is a verification scenario; the LIVE demonstration does not require a second Personal Agent.

---

### User Story 5 — The system tells the truth about what was actually shown (Priority: P2)

Before a demonstration an operator runs a **preflight readiness check**. After a run the operator exports
an **evidence record** of the operations actually performed. Readiness never stands in for a performed
operation, and neither changes the existing operation truth labels.

**Why this priority**: The project's credibility depends on never overclaiming (Constitution IX). A
correctly configured system has not yet communicated, and a successful local operation is not a remote one.

**Independent Test**: With everything in place the preflight reports `READY` and no operation is
`REMOTE_VERIFIED`. After a successful negotiation between independently hosted agents, that operation is
`REMOTE_VERIFIED` with run evidence. The same operation run on one machine keeps `truthLabel: LIVE` and is
`LOCAL_ONLY`.

**Acceptance Scenarios**:

1. **Given** a complete real setup, **When** the operator runs the preflight, **Then** each check is
   listed with its status and evidence and the result is `READY`, not `REMOTE_VERIFIED`.
2. **Given** a development-only substitute or loopback origin is in use, **When** the preflight runs,
   **Then** it reports `LOCAL_ONLY` and names the link.
3. **Given** a check cannot be performed, **Then** it is `NOT_VERIFIED`; **given** it is performed and
   fails, **Then** it is `FAILED`. In both cases the result is not `READY`.
4. **Given** an operation was only attempted, timed out or returned an unsuccessful response, **When** the
   evidence is exported, **Then** it is not `REMOTE_VERIFIED`.
5. **Given** a successful remote A2A operation, **When** the evidence is exported, **Then** it carries the run
   evidence of FR-038 from both sides and contains no secret.
6. **Given** a successful local operation, **When** it is reported, **Then** its `truthLabel` is unchanged
   (`LIVE`) and its deployment status is `LOCAL_ONLY`.
7. **Given** an order was accepted by the remote Market Agent, **When** the evidence is read, **Then**
   order placement may be `REMOTE_VERIFIED`, fulfillment is `SIMULATED`, payments and settlement are
   `truthLabel: FUTURE` with `implementationStatus: NOT_IMPLEMENTED`, and nothing states or implies that
   the order was paid or fulfilled.

---

### User Story 6 — Remote failures are safe, bounded and visible (Priority: P2)

Real networks fail. Certificates expire, DNS records disappear, hosts go down, answers get lost. In
every such case the system refuses or retries within the existing rules, never corrupts orders or stock,
and tells the owner what happened.

**Why this priority**: Local tests cannot reproduce the failure modes that make independent hosting
hard. Safe failure is part of "live".

**Independent Test**: For each listed failure, the observable result is a defined refusal or an
unconfirmed state that reconciles later, with no state corruption.

**Acceptance Scenarios**:

1. **Given** the Market Agent's certificate expires or changes to an invalid one, **When** the buyer or
   the Registry connects, **Then** the connection fails closed and the reason is reported.
2. **Given** the DNS TXT record is later removed, **When** an owner changes origin and re-verification
   runs, **Then** the existing re-verification rules apply and a previously `ACTIVE` agent is not
   silently re-labelled (D-012).
3. **Given** the Market Agent restarts mid-negotiation, **When** the buyer retries, **Then** persisted
   state and the existing replay rules apply (Feature 002/003).
4. **Given** the Registry, or another dependency of authentication, is unreachable, **When** an interaction needs it, **Then**
   it fails closed before any business message is sent.

---

### User Story 7 — A third party can repeat the LIVE demonstration (Priority: P3)

A person who did not build the system follows the documentation to stand up their own independently
hosted agent, register it, and complete the end-to-end journey against the shared Registry, producing
evidence that matches the project's claims.

**Why this priority**: "Independently operated" is only credible if someone other than the author can do
it. It validates the documentation and the minimum requirements.

**Independent Test**: A second operator, using only the repository documentation and their own domain,
host and OIDC identity, reaches `ACTIVE` with a `LIVE` proof and completes one order.

**Acceptance Scenarios**:

1. **Given** the runbook and the prerequisites listed in it, **When** an operator follows it, **Then**
   every step has an observable success check and a documented failure explanation.
2. **Given** a completed run, **When** the operator exports the evidence, **Then** it contains the link
   labels, the timeline and the identities involved, and no secret.

---

### User Story 8 — The same agent artifacts run on Google-managed and independent infrastructure (Priority: P2)

An operator deploys AEN components built from the same source either on Google-managed infrastructure or
on infrastructure they operate themselves. Only configuration and the surrounding hosting differ.

**Why this priority**: It shows that the Google-first demonstration has not turned into a Google-only
core (D-004).

**Independent Test**: The artifacts of one commit run in at least two distinct deployment environments
within the selected deployment model (OD-4, OD-6; SC-011), with no source change and no Google-only
dependency in the AEN core. In the LIVE demonstration the Personal Agent runs in Google Cloud and the Market
Agent in an external non-Google environment (§2, OD-7); the rest of the AEN infrastructure need not be spread
across clouds.

**Acceptance Scenarios**:

1. **Given** one commit, **When** an agent is deployed in a supported environment, **Then** it runs from
   the same artifacts as elsewhere and differs only in configuration and hosting.
2. **Given** an independently operated agent with no Google account or Google workload identity, **When**
   it joins, **Then** no AEN contract requires either one. (The choice of OD-1 may still require owners
   to hold an identity at the selected provider.)
3. **Given** a hosting environment that cannot keep a component's persistence guarantees, **When** the
   deployment model is chosen, **Then** that component is not deployed there (FR-043).
4. **Given** the Personal Agent in the primary Google Cloud environment and the Market Agent in an external
   non-Google environment, **When** the LIVE demonstration runs, **Then** the whole journey of §2 completes
   in one run and every buyer-initiated A2A operation in it is `REMOTE_VERIFIED`. A single successful operation does not
   satisfy this.

---

### Edge Cases

- **Non-443 or non-HTTPS origin:** rejected in production-like profiles (D-013); the documentation must
  say agents need their own hostname on 443, directly or behind TLS termination.
- **Two operators claim the same origin:** one ACTIVE agent per origin (D-012, `ORIGIN_CONFLICT`).
- **Agent behind NAT or firewall:** a Market Agent that cannot accept inbound HTTPS cannot be verified or
  used. Outbound-initiated or relay connectivity is **not** part of this feature (see §13).
- **DNS caching and propagation:** a fresh TXT record may not be visible immediately; verification is
  owner-triggered and the existing attempt limits apply (D-012).
- **OIDC token expiry during a long session:** CLIs holding a static owner credential stop working when
  it expires; the behaviour must be a clear authentication failure, not a silent downgrade.
- **A key binding is removed, or an agent restarts,** while signed requests are in flight (D-054). For the
  implemented D-036 mechanism: issuer key rotation or restart while tokens are in flight (bounded window).
- **Clock skew** between independently run hosts affecting 300-second tokens, offer expiry and the
  24-hour order window.
- **Certificate chain, SNI or hostname mismatch** between the certificate and the verified hostname.
- **HTTP redirects:** never followed by Registry or agent egress (D-014); a host that redirects fails
  verification.
- **IPv4/IPv6 split:** a name that resolves differently per family; the pinned-address rules apply.
- **Public rate limits:** remote discovery and card checks consume the Registry's public read budget
  (D-041); heavy use must degrade with the existing rate-limit response, not fail silently.
- **Mixed run:** one real agent and one local development agent in the same run is `LOCAL_ONLY`, never
  `REMOTE_VERIFIED`.
- **Accidental secrets:** a real OIDC token or key pasted into a config example, log, event or evidence
  export must never occur; exports are checked.

---

## Requirements *(mandatory)*

### Functional Requirements

**Hosting and endpoints**

- **FR-001**: A Market Agent MUST be deployable on a host with no access to the Registry's, the issuer's
  or the Personal Agent's filesystem, database, process space or loopback network, and MUST run with its
  own isolated configuration and store (D-037, D-043).
- **FR-002**: A Personal Agent MUST run on a separate host or network from the Market Agent and the
  Registry. Its Feature 002–003 operations MUST need only outbound HTTPS, with no inbound A2A listener.
  Its registration still requires a verified origin serving its Agent Card (Feature 001).
- **FR-003**: Every public agent endpoint, the Registry API and any token or key source MUST be served over
  HTTPS with a certificate valid for the verified hostname. Plain HTTP and certificate-verification
  bypasses MUST be refused in production-like profiles.
- **FR-004**: Each agent MUST be reachable at its own eligible hostname on port 443 (D-013), either
  directly or behind TLS termination; the documentation MUST state which arrangements were verified.
- **FR-005**: The agents' startup validation MUST reject, in production-like profiles, any local
  development switch, `http://` URL, loopback origin or Simulated-DNS setting (existing behaviour,
  retained and covered by tests for the new deployment shape).
- **FR-006**: The Registry MUST be deployable as a publicly reachable HTTPS service in a production-like
  profile with real OIDC configuration, a real DNS resolver and its database, and the deployment shape
  MUST be documented. This closes the gap noted in the Registry README §10.

**Ownership and registration**

- **FR-007**: An owner MUST be able to register an agent, receive a DNS TXT challenge, publish it in the
  owner-controlled DNS zone of the origin's hostname, and have the Registry verify it with the live
  resolver. A correct proof permits verification; a missing or incorrect proof MUST fail it; and the
  verified origin and the Agent Card authority MUST remain consistent (D-015). Registration MUST include a
  public signing key and a valid proof of possession, and the agent and its first ACTIVE key MUST be created
  atomically (D-060).
- **FR-008**: The Registry MUST label a proof derived from a real DNS TXT lookup `LIVE` and one derived
  from Simulated DNS `SIMULATED`, and the label MUST be preserved through discovery and to the agents
  that rely on it. Feature 001's historical `SIMULATED` evidence MUST NOT be altered or relabelled.
- **FR-009**: Verification MUST fetch the Agent Card from the verified origin over HTTPS, validate it
  against the existing rules (D-015), and fail closed for any certificate, redirect, address or content
  violation.
- **FR-010**: The system MUST NOT allow the same hostname to hold two ACTIVE agents (D-012) and MUST
  report an origin conflict between independent operators clearly.

**Owner authentication**

- **FR-011**: In production-like profiles the Registry MUST authenticate owners only with OIDC tokens
  from the configured provider ([NEEDS CLARIFICATION: which OIDC provider — see OD-1]) and MUST derive
  the owner only from the verified `(issuer, subject)` pair, never from request content.
- **FR-012**: The mock principal MUST remain impossible to enable in production-like profiles (existing
  guard), and the readiness check MUST report a run that uses it as `LOCAL_ONLY`.
- **FR-013**: Owner-facing commands that use an owner credential MUST handle token expiry explicitly:
  an expired or rejected credential yields a clear authentication error, and any supported renewal
  mechanism MUST keep secrets out of source, logs, events and ordinary records.
- **FR-014**: The owner identity MUST remain a human identity bound to agents by the Registry; it MUST
  NOT be reused as an agent-to-agent credential.

**Agent-to-agent authentication and trust**

- **FR-015**: A Market Agent MUST accept an A2A call only if it is authenticated by a trust relationship
  the Market Agent's operator has explicitly configured, is intended for that Market Agent's own AEN
  Agent ID, and is within its validity.
- **FR-016**: The authentication trust relationship between agents is the signed-request profile approved in
  OD-2 (D-054), with the AEN Registry as the authority that binds public keys to AEN Agent IDs. It MUST be
  documented, configured explicitly (including which Registry the agent trusts), and observable in events.
- **FR-017**: The caller's identity MUST come only from the authenticated binding; an AEN Agent ID in a
  message body or Agent Card is never authentication (existing rule, retained).
- **FR-018**: A Market Agent MUST NOT act on an A2A request unless the mechanism selected in OD-2 has
  established all of the following:
  1. an authenticated sender;
  2. a binding of that sender to the correct canonical AEN Agent ID, resting on AEN Registry information or
     on configuration authorized by the agent's owner;
  3. request integrity;
  4. authorization to call this Market Agent, with the audience and request-context restrictions
     appropriate to the mechanism;
  5. replay protection, so that a repeated request causes no second state change.

  The sending agent MUST be `ACTIVE` as last confirmed by the mechanism, with any staleness window
  documented. If any of these cannot be established, including because a needed dependency is
  unreachable, the request MUST be refused with no state change.

  Under the approved mechanism (OD-2, D-054), an AEN-specific HTTP Message Signatures (RFC 9421) profile:
  - each calling agent signs its outgoing A2A requests with its own private key, whose public key its owner
    authorized for its AEN Agent ID in the Registry;
  - the receiver resolves that key from the Registry by the claimed AEN Agent ID and verifies the signature,
    the Agent ID, the target and the authorization conditions itself;
  - the signature MUST cover the HTTP method, target URI, `Content-Digest`, content type, A2A version, the
    relevant security extension headers and the target Agent ID, and the receiver MUST check the digest
    against the body;
  - creation time, expiry, nonce, key identifier and replay protection are mandatory;
  - the signature algorithm comes from the registered key's policy, never from the request;
  - no central token issuer is a mandatory component.

  The failure behaviour is approved in principle (D-056):
  - a required extension that is not supported or activated is answered with `ExtensionSupportRequiredError`
    (-32008);
  - once the extension is activated, a missing or invalid signature is answered with HTTP 401 with
    `WWW-Authenticate` and `Accept-Signature`.

  Algorithms, validity window, clock tolerance, the exact header list (including whether the signature must
  cover `Authorization`), nonce retention and the remaining error-response details, such as response bodies
  and challenge parameters, are not yet specified.

  Human owner identity, workload identity, canonical AEN Agent identity and A2A request authentication
  stay separate (§3): establishing one MUST NOT by itself establish another. The selected mechanism's
  documentation MUST state where integrity protection starts and ends (for example at a TLS termination
  component).
- **FR-019**: Private signing keys MUST never be written to source, logs, events or ordinary application
  records. Behaviour on key or credential rotation and restart, and the remaining validity of already
  issued credentials, MUST be documented, and immediate revocation MUST NOT be claimed unless the selected
  mechanism provides it.
- **FR-020**: Each rejected authentication (expired, wrong audience, untrusted source, invalid signature,
  unknown key, wrong binding, and for signed requests also replay, digest mismatch, a missing covered
  component or wrong target) MUST record an observable event without storing the credential or any secret.

**Discovery and card validation**

- **FR-021**: A Personal Agent MUST obtain a counterpart's identity, origin and interface only from the
  Registry's `ACTIVE` record, and MUST re-confirm `ACTIVE` before each message (existing behaviour,
  verified over the network).
- **FR-022**: Common security bootstrap (D-058). Before **every** outgoing A2A message the Personal Agent
  MUST read a fresh `ACTIVE` Registry record, select the endpoint from its verified copy, fetch the live Agent
  Card from the Registry-verified origin through the SSRF-safe pinned egress, validate its schema and that its
  interface URL equals the selected endpoint, and require the negotiation and signed-request extensions (and
  the order extension for order messages) and `AEN-Signature`. Cards MUST NOT be cached, and a card MUST NOT
  weaken the AEN security baseline. Details:
  [security bootstrap](../002-a2a-agent-interaction-negotiation/contracts/agent-cards.md#security-bootstrap-d-058).
  D-052 introduced the check for order messages only; D-058 extends it.
- **FR-023**: Every outbound fetch by the Registry or an agent MUST use the SSRF-safe egress: global
  addresses only, pinned connection, no redirects, no proxy environment, strict timeouts and size limits
  (D-014). No test-only override MUST be reachable in production-like profiles (D-026).

**Remote interaction**

- **FR-024**: Negotiation, order placement, order status and order cancellation MUST work between
  independently hosted agents with the same request, response, error and idempotency semantics defined
  in Features 002 and 003, with no change to those contracts. The authentication amendments of D-055 belong
  to the prerequisite feature, not this one, and preserve negotiation and order behaviour.
  Under D-058, a failed bootstrap step sends no A2A message, never falls back to cached data or a weaker
  authentication method, and is recorded with a bounded reason observed by the buyer only.
- **FR-025**: The D-051 reconciliation rules (stored unconfirmed messages, bounded retries, resend by
  `order status`) MUST hold over real network failures, including lost answers and timeouts.
- **FR-026**: The system MUST NOT route, proxy, store or inspect A2A message content in the Registry or
  in any component other than the two communicating agents. A token source, if the selected mechanism has
  one, sees credential requests only.
- **FR-027**: Timeouts, retry limits and clock-skew tolerances applicable to remote operation MUST be
  explicit, documented and covered by tests, and a violation MUST produce a defined refusal.

**Truth labelling and readiness**

- **FR-028**: Existing operation truth labels (`truthLabel` and the Feature 001 proof label) MUST keep
  their established meaning, fields and values; Feature 004 MUST NOT change any of them. Deployment and
  connectivity evidence MUST be recorded separately, with the statuses of §4: `LOCAL_ONLY`, `READY`,
  `REMOTE_VERIFIED`, `NOT_VERIFIED`, `FAILED`. A `truthLabel` of `LIVE` MUST NOT by itself lead to
  `READY` or `REMOTE_VERIFIED`.
- **FR-029**: A preflight readiness check MUST report each of: DNS proof present and valid; HTTPS endpoint
  and certificate valid; Registry discovery succeeds; Agent Card validation succeeds; required identity and
  trust configuration present; required remote endpoints reachable. It MUST give `READY` only if every
  check succeeds against real remote endpoints with no development substitute. `READY` MUST NOT be reported
  or worded as `REMOTE_VERIFIED`: preflight performs no business operation.
- **FR-030**: A check that was not or could not be performed MUST be `NOT_VERIFIED`, and one that was
  performed and failed MUST be `FAILED`. Neither counts toward `READY`.
- **FR-031**: Physical fulfillment MUST remain `SIMULATED`, and no component may show an order as paid,
  shipped or delivered. Neither a successfully placed order nor a `REMOTE_VERIFIED` order operation may be
  presented as evidence that payment or fulfillment occurred.
- **FR-032**: No development-only capability (mock principal, Simulated DNS, `http://localhost`,
  test egress overrides, local-development switches) MAY be enableable in a production-like profile, and
  tests MUST prove it for each.

**Security, configuration and secrets**

- **FR-033**: No secret (OIDC token, owner credential, signing key, TLS private key, session value) MAY
  appear in source control, example configuration, logs, events, exports or the readiness report.
  Example configuration MUST use clearly named placeholders and real configuration files MUST be
  git-ignored with restrictive permissions where they hold credentials (D-043).
- **FR-034**: Each process MUST keep isolated configuration and MUST refuse to start on a mismatched
  agent identity, role or store (D-043 safeguards retained for the remote shape).
- **FR-035**: Automated tests MUST NOT contact real external services, real domains, a real OIDC
  provider or real DNS. The real-network verification MUST be a separately documented, owner-run
  procedure (see §12, OD-5), with its evidence recorded without secrets.

**Observability and documentation**

- **FR-036**: Both agents and the Registry MUST record events for the new remote-specific outcomes
  (authentication rejected by reason class, card check failed by reason class, certificate or connectivity
  failure by reason class) using the existing event model and unchanged truth labels, without secrets.
- **FR-037**: A runbook MUST document prerequisites (domain, certificate, host, OIDC identity), setup
  order, the §2 run preconditions, per-step success checks, failure explanations and teardown, and MUST state which parts were
  verified and which are assumptions.
- **FR-038**: A demonstration evidence export MUST combine the preflight report, the timeline and the
  participating identities, be reviewable by a third party without access to any secret, and give for each
  operation: the run ID (unique to its run and shared by all operations of that run); timestamp; source and target canonical AEN Agent IDs (the source is the agent
  that initiates the request; the response belongs to the same operation); source and target
  deployment classification (where and how each agent ran, including the hosting provider and environment
  as declared by its operator); operation type; result; deployment evidence
  status; correlation identifiers (existing message, negotiation or order identifiers); and sanitized
  evidence from **both** sides. `REMOTE_VERIFIED` MUST be given only for an actual A2A operation that succeeded
  between independently hosted agents, with matching evidence from both sides in that run. Readiness, an
  attempted request, a timeout or an unsuccessful response MUST NOT establish it. No message contract
  changes to carry run data. Evidence MUST exclude tokens, private keys, credentials and secrets.
- **FR-039**: The documentation MUST NOT claim a component, provider or deployment arrangement works
  remotely until it has been connected and verified (project rule), and MUST list known limitations.

**Portability, provider boundaries and hosting**

- **FR-040**: AEN agent artifacts built from one commit MUST run in Google-managed and independently
  operated environments, within the selected deployment model, without source changes. The LIVE
  demonstration MUST execute the complete journey of §2 in one run, with the Personal Agent in the primary
  Google Cloud environment and the Market Agent in an external non-Google environment that is independently
  operated from it. The external participant MUST have its own hosting, domain and verified AEN identity
  (OD-7, D-053). The AEN core
  (Registry identity and domain model, agent business logic and agent-to-agent contracts) MUST NOT require
  a Google-only business contract, agent protocol or cloud SDK.
- **FR-041**: Canonical identity continuity:
  1. The canonical AEN Agent ID is assigned and controlled by the AEN Registry.
  2. It MUST remain unchanged when the agent's workload is recreated or relocated. Provider-specific
     identities, including Google resource IDs and SPIFFE identities, MUST NOT replace it, and it MUST NOT
     be derived from them.
  3. A workload MUST NOT inherit an existing AEN Agent ID merely by claiming it in configuration, an Agent
     Card or an A2A message.
  4. A workload restart that preserves its existing trusted identity MUST remain supported.
  5. Changing an agent's origin keeps the Feature 001 flow: the authenticated owner changes it through the
     existing Registry mechanism, the Agent ID stays the same, and fresh DNS ownership verification is
     required. The change MUST also be authorized by the current ACTIVE signing key, including before first
     activation (D-059, D-060).
  6. Replacing the workload's identity (the provider identity, credential or cryptographic key it uses to
     authenticate as the agent) while keeping the same origin is **not supported in Feature 004**
     (rebinding is deferred pending OD-8). The exception is the agent's own signing key, which is replaced only
     by the rotation or recovery defined in the D-055 specification.
  7. A new identity MUST NOT authenticate as the existing agent merely by presenting its Agent ID,
     controlling the same DNS hostname or holding a valid TLS certificate. Where a deployment produces a
     new identity that would need rebinding, authentication MUST fail closed until an explicit
     owner-authorized rebinding mechanism exists.
  8. An agent's trusted identity, as a caller, is the key bound to its AEN Agent ID in the Registry (OD-2,
     D-054). Signature validity and the effect of removing a key MUST be documented, and immediate
     revocation MUST NOT be claimed without evidence.

  Items 6 and 7 concern how an agent authenticates as a caller.

  **Routine renewal is not identity replacement:** renewing an owner credential for the same principal and
  renewing a TLS certificate for the same verified hostname. Replacing an agent's own signing key is not
  routine renewal. It follows the [D-055 specification](../identity-security/D-055-direct-signed-requests-technical-specification.md), delivered by the prerequisite feature:
  - rotation requires owner authentication, a signature by the current ACTIVE key and proof of possession of
    the new key;
  - recovery requires owner authentication, a fresh DNS TXT proof at an available verified origin and proof of
    possession of the replacement key. It applies only to an agent with signing-key history, does not require
    `ACTIVE` lifecycle status and is not prevented by an existing ACTIVE key (D-061, D-062);
  - an agent that has never had a signing key is retired and registered again under a new Agent ID (D-060,
    D-061).

  Behaviour during an origin transition is open (D-063).

  **Recreated workloads:** recreation is supported when the existing trusted principal (under D-054, the agent's
  private key) is preserved. A
  recreation or replacement that yields a different principal needs an identity lifecycle operation that
  Feature 004 does not implement, so item 7 applies. This holds for any provider.

  **Endpoint identity continuity is not implemented.** Origin verification and TLS authenticate the
  hostname and the connection; they do not independently prove that the server still represents the expected
  canonical AEN Agent ID. A replacement server that controls the same verified hostname and holds a valid
  TLS certificate may still be accepted by callers that rely only on origin and TLS validation (OD-8).
- **FR-042**: No Preview or Limited Preview service MAY be a mandatory dependency, requirement or
  success criterion of this feature.
  D-058 does not waive this; see OD-9.
- **FR-043**: A stateful component MUST NOT be deployed on a runtime that cannot keep its persistence
  guarantees. In particular, a component using the current SQLite single-writer store MUST NOT be deployed
  on ephemeral, network-mounted or multi-instance hosting.
- **FR-044**: The readiness report and evidence export MUST list physical fulfillment with `truthLabel:
  SIMULATED` and `implementationStatus: SIMULATED`, and payments and settlement with `truthLabel: FUTURE`
  and `implementationStatus: NOT_IMPLEMENTED`. They MUST NOT describe the whole commerce lifecycle as
  live or remotely verified.
- **FR-045**: Before the LIVE demonstration, an owner-run database compatibility check (FR-035) MUST be
  recorded. **If Cloud SQL is selected:** it checks the actual deployed PostgreSQL version, the Registry's
  connection, its migrations and its required database operations (registration, verification, discovery,
  owner lookup, activity check and deactivation), and records the result. **If Cloud SQL is not
  selected:** the Cloud SQL criterion is `NOT APPLICABLE`, and the selected database alternative, its
  version and the result of the same compatibility check are recorded. Cloud SQL is optional.

### Key Entities

- **Public origin**: the `https://<hostname>` an agent is verified at, with its certificate, DNS zone
  and operator. One ACTIVE agent per origin (existing).
- **Operator**: the human or organisation that owns the hostname, the host and the owner OIDC identity of
  an agent. Independent operators share no infrastructure.
- **Owner identity**: the verified `(issuer, subject)` pair of an OIDC token (existing Principal).
- **Trust configuration**: the explicit, per-agent statement of which authentication sources (for example
  public keys) and which Registry an agent trusts. Today it is the single `AEN_AGENT_TOKEN_ISSUER_URL` of D-044; the configuration for the D-054 target is not yet specified.
- **Agent token**: the short-lived caller credential used today (existing, D-036).
- **Agent key binding** (approved target, D-054): the owner-authorized public key and its algorithm policy,
  associated with one AEN Agent ID in the Registry. Not implemented.
- **Operation truth label**: the existing `truthLabel` or proof label; unchanged by this feature.
- **Deployment evidence status**: `LOCAL_ONLY`, `READY`, `REMOTE_VERIFIED`, `NOT_VERIFIED` or `FAILED`.
- **Demonstration run**: one bounded execution with a unique run ID.
- **Readiness report**: the preflight checks, their statuses and evidence.
- **Demonstration evidence record**: the export of FR-038 for one run.

## 4. Operation truth and deployment evidence

Two separate questions, never merged into one field.

### Operation truth (existing, unchanged)

| Label | Meaning | Examples |
|---|---|---|
| `LIVE` | Real handling by the system, as Features 001–003 define it, **including local demonstrations** | Feature 003 order handling, stock checks, stock changes and order events; a DNS proof read from a real zone |
| `SIMULATED` | A deliberately visible stand-in, or an activity not actually performed, as already used | Physical fulfillment; Simulated DNS |
| `EXPLORATORY`, `FUTURE` | Reserved values in the Feature 001 contract; not emitted today | — |

`TEST` describes automated-test execution (test egress overrides, test clocks, fixtures). It is **not a
value of any `truthLabel` field** in the Feature 001–003 contracts (Features 002–003 fix theirs to
`LIVE`), and this feature does not add it. Existing fields, payloads and values do not change.

### Deployment and connectivity evidence (proposed Feature 004 statuses)

| Status | Meaning |
|---|---|
| `LOCAL_ONLY` | Ran on one machine, over loopback, or with a development substitute |
| `READY` | Preflight checks succeeded against real remote endpoints; no operation is shown by this |
| `REMOTE_VERIFIED` | An actual successful A2A operation between independently hosted agents, supported by run-specific evidence (FR-038) |
| `NOT_VERIFIED` | Not checked, not attempted, or cannot be established |
| `FAILED` | Attempted or checked, and unsuccessful |

"Independently hosted" means the two agents share no host, filesystem, database, process space or
loopback network (FR-001, FR-002). Part of this is declared by operators and cannot be proven by software
alone; the evidence records the declaration as such.

Rules: a successful local operation may carry `truthLabel: LIVE` and is still `LOCAL_ONLY`;
configuration or readiness alone never shows communication; records are never rewritten after the fact.

### Capability and implementation status

`truthLabel` (truth of what is shown), `implementationStatus` (whether a capability is built) and
`connectivityStatus` (the statuses above) are **separate concepts**. A value of one is never written into
another, and none of them adds a field or value to the Feature 001–003 contracts.

| Item | `truthLabel` | `implementationStatus` | `connectivityStatus` |
|---|---|---|---|
| Payment and settlement | `FUTURE` | `NOT_IMPLEMENTED` | not applicable |
| Physical fulfillment | `SIMULATED` | `SIMULATED` | not applicable |
| A real order handled on one machine | `LIVE` | implemented (Feature 003) | `LOCAL_ONLY` |

Nothing stands in for payment or settlement. No deployment or connectivity result changes the first two
rows (FR-044).

### Initial demo identity and provider independence (D-058)

- **FR-046**: The initial demonstration MUST use Google Agent Identity for its Google Cloud-hosted agent, as
  a real part of the authentication flow. The receiver MUST verify the Google-issued identity against a trust
  profile and MUST require that its subject maps to the same canonical AEN Agent ID as the key that verified
  `AEN-Signature`. A missing mapping or a mismatch is refused without state change. Whether a request that
  carries no Google identity at all is refused is undecided (OD-10).
- **FR-047**: Google Agent Identity MUST NOT replace `AEN-Signature`. Every agent, on any provider, uses
  `AEN-Signature`; a provider identity is added through an explicit trust profile and subject-to-AEN-Agent-ID
  mapping. The external non-Google Market Agent MUST NOT need a Google identity, account or SDK.
- **FR-048**: The demonstration and its evidence export MUST show the trust profile, the verified provider
  subject, the mapped AEN Agent ID and the signature result, without tokens or key material.

The flow and its unvalidated parts are in
[Google Agent Identity](../../docs/architecture/GOOGLE_AGENT_IDENTITY.md). Multi-provider trust profiles beyond
the one needed for the demonstration are future scope; only the Google profile is in the initial demo.

**Implementation sequence** (no plan or tasks exist yet): (1) prerequisite feature: signed requests, Registry
key binding and the security bootstrap (D-055, D-058); (2) validate the Google items and decide OD-9 to
OD-11; (3) Google identity mapping and verification (the delivering feature is undecided, OD-12);
(4) Feature 004 deployment and the LIVE demonstration.

## 5. Dependencies on Features 001–003

| Reused capability | Feature | Used for |
|---|---|---|
| Owner registration, DNS TXT challenge, owner-triggered verification, ACTIVE/DEACTIVATED lifecycle, origin rules, discovery | 001 | Hosting an agent at a verified origin and finding it |
| Production-shaped OIDC verifier, live TXT resolver, SSRF-safe pinned egress, startup guard | 001 | Real owner identity, real DNS proof, safe remote fetching |
| Agent Cards, negotiation extension, token issuance and verification, per-agent stores, `--config` isolation, timeline and events | 002 | Remote negotiation and observable trust |
| Order extension, live card check before order messages, atomic stock, idempotency, reconciliation, cancellation | 003 | Remote order placement, status and cancellation |

**Expected change surface (proposal, not a plan):** the Registry needs a production run shape (FR-006);
agent authentication changes to signed requests (OD-2, D-054), which needs a Registry key binding
(Feature 001) and new authentication (Feature 002), delivered by the prerequisite feature (D-055);
owner-credential handling needs an expiry story (FR-013);
a readiness check and evidence export are new (FR-029, FR-038); same-origin rebinding is proposed for deferral (OD-8). Features 002–003 message contracts MUST
NOT change (FR-024).

## 6. Technical and security constraints

- Registry stays the technical identity and discovery authority and **never relays A2A messages**
  (FR-026, D-003, D-011).
- Agents stay cloud-agnostic: no requirement to run on any specific provider, and no cloud SDK in an
  agent (D-004, Constitution V).
- No new service, broker or infrastructure component unless justified against the demonstration goal
  (Constitution XI, D-016); every proposed component in the plan must name the FR it serves.
- SSRF-safe egress for every outbound fetch; no new arbitrary-URL path (CLAUDE.md).
- Ownership comes only from authentication context, never from caller-supplied owner IDs (CLAUDE.md).
- No real wallets, mainnet transactions, paid cloud resources or production credentials are created by
  specification or by automated tests; anything real is an owner-run, explicitly authorised step.
- Pinned protocol and library versions remain as recorded (A2A v1.0.1, `jose` 6.3.1, Node 26.13.1).
- Specification and automated tests contact no real external service (FR-035).

### Hosting and persistence (per §15 findings)

- Cloud Run's writable filesystem is ephemeral and memory-backed, its NFS mounts do not support file
  locking, and it scales across multiple instances. The Market Agent's SQLite store (D-037, D-050) is
  therefore not a safe assumed fit there (FR-043). How it is hosted is **OD-6** (open).
- A single VM with persistent storage is a candidate for the current Market Agent implementation.
- The Registry API on Cloud Run with managed PostgreSQL is a possible deployment option. The Registry
  and the Market Agent may use different hosting models (see OD-6). Cloud SQL lists
  PostgreSQL 18.6 as available and default; the Registry uses PostgreSQL 18. No obvious extension
  dependency was found, but the inspection was **not a complete audit** (FR-045).
- *Inference, not tested:* the local token issuer's in-memory signing key (D-036) would differ per
  instance and per restart, so it is not a fit for multi-instance hosting as it stands.

### Domains and ownership proof

- Each verified origin uses a custom domain whose DNS zone the operator controls, so the operator can
  publish the real TXT proof (FR-007). *Inference:* a provider-assigned hostname whose zone the operator
  cannot edit cannot carry that proof.
- Where Cloud Run is selected, the documented production route for a custom domain is a global external
  Application Load Balancer with a serverless NEG, which offers Google-managed certificates. Cloud Run
  domain mapping is Preview and not recommended for production (FR-042).
- *Cloud Run packaging:* Cloud Run runs container images. Its source deployment builds them with Cloud
  Build and Buildpacks, without a local Docker installation or a Dockerfile (a Dockerfile is used if
  present), and stores them in Artifact Registry. Building this repository that way, including the pinned
  Node version, was **not tested**.
- Domain, load balancer and host costs need explicit owner authorisation before anything is created.
- Who owns names and hosts (OD-3), the deployment model (OD-4) and the demonstration minimum (OD-5)
  remain open.

## 7. Out of scope

Payment, settlement, wallets, AP2, x402, MCP, blockchain; real fulfillment; a hosted AEN platform;
Kubernetes, Terraform and cloud-specific IaC; deployment automation (unless approved, §12 OD-5);
high availability and scaling; outbound-initiated connectivity or relay for agents that cannot accept
inbound connections; a Supplier Agent; new negotiation or order behaviour; WebSocket bindings; agent
reputation.
Also out of scope: Google Agent Registry synchronization, Agent Gateway, Gemini reasoning, ADK
integration, Pub/Sub and BigQuery analytics, a PostgreSQL persistence adapter for agents, full issuer
federation by assumption, implementing Visa TAP or MPP, multi-seller discovery, seller comparison, automatic
product search or selection, fallback between sellers, and all Last City features.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An independently operated Market Agent on a real hostname reaches `ACTIVE` with a `LIVE`
  proof label through the real DNS record, and appears in discovery, against a publicly reachable HTTPS Registry in a production-like profile with real
  OIDC, a real DNS resolver and its database. (US1, FR-006)
- **SC-002**: A Personal Agent on a different host and network discovers it through the Registry and
  passes the live card check on 100% of attempts in the verification run, with every refusal case in US2
  reproducing its documented refusal and recording a secret-free event. `ACTIVE` is re-confirmed before
  every message. (US2, FR-021, FR-036)
- **SC-003**: Every one of these is rejected by the Market Agent with no state change and an observable
  event: no credential, expired, not yet valid, wrong audience, untrusted source, bad signature, wrong
  identity binding; an altered body or other covered component, or a missing required one; and a replayed request
  causes no second state change. (US3, FR-018)
- **SC-004**: In one owner-initiated LIVE demonstration run, with the Personal Agent in Google Cloud and the
  Market Agent in an external non-Google environment and the §2 run preconditions met, the complete journey
  succeeds in order: the Registry
  discovery returns the external Market Agent; negotiation with at least one counteroffer ends `AGREED`; the
  order is `PLACED`; `order status` returns it; cancellation makes it `CANCELED`. Results, errors and
  idempotency match the loopback run, and the seller's stock goes N → N−q → N. The hosts share no
  filesystem, database, process space or loopback, each process uses its own configuration and store, and the
  Personal Agent exposes no inbound A2A listener. A partial journey does not meet this. (US4, US8, FR-001,
  FR-002, FR-024, FR-040)
- **SC-005**: With a lost answer injected after the seller processed an order, `order status` resolves the
  state with exactly one order and exactly one stock decrement. (US4, FR-025)
- **SC-006**: The preflight gives `READY` for a complete real setup; breaking any one FR-029 check gives
  `FAILED` or `NOT_VERIFIED` for it, and any development substitute gives `LOCAL_ONLY`, each naming the
  link. None of these results is ever `REMOTE_VERIFIED`. (US5, FR-029, FR-030)
- **SC-007**: Each failure in US6 yields its documented refusal or unconfirmed-and-reconcilable outcome
  and leaves orders and stock unchanged, with a secret-free event naming the reason class.
- **SC-008**: A person who did not build the system, following only the runbook, their own domain and
  their own OIDC identity, reaches `ACTIVE` with a `LIVE` proof and completes one order, and the evidence
  export contains no secret. This does not by itself require that person to be the external participant of
  SC-011; one participant may meet both only if all conditions of both hold. A Market Agent run by that person
  can receive the order only if it is the counterpart that the existing discovery selects (§2); how this
  criterion is run alongside the demonstration's Market Agent is open under OD-5. (US7)
- **SC-009**: No secret appears in any repository file, log, event, export or readiness report; the
  existing secret sweeps are extended to the new outputs and pass. Example configuration holds only named
  placeholders, and real files holding credentials are git-ignored with restrictive permissions. (FR-019,
  FR-033)
- **SC-010**: Features 001–003 automated suites (Registry 544, agents 703 at `1a892b5`) still pass
  unchanged except for amendments recorded and approved in the plan, and their payload schemas, including
  `truthLabel` values, are unchanged. The prerequisite feature's authentication amendments (D-055) are
  recorded and verified there.
- **SC-011**: The evidence of the SC-004 run shows that the journey crossed providers: agent artifacts built
  from one commit ran the Personal Agent in Google Cloud and the Market Agent in an external non-Google
  environment independent of it (§2), with configuration and hosting differences only. All A2A requests of
  the journey are **initiated by the buyer**: the Personal Agent in Google Cloud sends each request (quote,
  each counteroffer or acceptance it sends, order placement, status, cancellation) to the external Market
  Agent, which returns the response of that same operation. For **each** buyer-initiated operation there is
  evidence from **both** agents, joined by the run's shared run ID and the operation's correlation
  identifiers, and the status is `REMOTE_VERIFIED` (FR-038). The journey is `REMOTE_VERIFIED` only if every
  one of those operations is. Registry discovery is evidenced by the recorded counterpart, and is not itself
  an A2A operation. The external participant uses its own hosting and domain and holds a verified AEN
  identity; who operates it is OD-3. A connectivity test, a single successful operation, two Google Cloud
  environments or a documented portability claim do not meet this. A dependency review shows the AEN core
  needs no Google-only contract, protocol or SDK. (US8, FR-038, FR-040)
- **SC-012**: In the readiness report, evidence export, timeline, command output and runbook: fulfillment
  is `SIMULATED`, payments and settlement are `FUTURE` (`implementationStatus: NOT_IMPLEMENTED`), and no order is stated or implied to be
  paid, shipped, delivered or fulfilled. (US5, FR-028, FR-031, FR-044)
- **SC-013**: In a production-like profile, each development-only switch, substitute and test override is
  refused or unreachable; none can be enabled. Plain `http://` endpoints and certificate-verification
  bypasses are refused. (FR-003, FR-005, FR-012, FR-023, FR-032)
- **SC-014**: The Registry rejects every owner call made with a mock principal, a non-allowlisted issuer,
  another audience or an expired credential, with an authentication error that the owner CLI reports
  clearly; an accepted call's owner is the verified `(issuer, subject)`, unaffected by any caller-supplied
  owner identifier; the Market Agent rejects an
  owner credential presented as an agent credential; and a message-supplied Agent ID never changes the
  authenticated caller. (FR-011, FR-013, FR-014, FR-017)
- **SC-015**: A real DNS proof is shown as `LIVE` and a Simulated one as `SIMULATED` wherever it is relied
  on, with historical evidence unchanged; a second ACTIVE agent on one hostname is refused with an origin
  conflict; and an unperformed check is `NOT_VERIFIED`, never `READY`. (FR-008, FR-010, FR-030)
- **SC-016**: A unique marker sent in A2A message content is found in no Registry or token-source store or
  log; a process started with a mismatched identity, role or store refuses to start; and the automated
  suites pass with no access to any real external service. (FR-026, FR-034, FR-035)
- **SC-017**: A documentation review against the runbook finds the verified hosting and TLS arrangements,
  prerequisites, setup order, per-step checks, failure explanations and teardown, the trust configuration,
  rotation behaviour and remaining credential validity, timeouts, retry limits
  and clock tolerances, and known limitations (including the absence of endpoint identity continuity, FR-041) all stated, with
  no unverified arrangement claimed to work.
  (FR-004, FR-006, FR-016, FR-019, FR-027, FR-037, FR-039, FR-041)
- **SC-018**: A database check record exists before the LIVE demonstration. With Cloud SQL: the deployed
  PostgreSQL version and passing results for connection, migrations and each required operation of FR-045.
  Without it: the Cloud SQL criterion is marked `NOT APPLICABLE`, and the selected database alternative,
  its version and its passing compatibility result are recorded. (FR-045)
- **SC-019**: Canonical identity continuity (FR-041), using the OD-2 mechanism: (a) after a restart or a
  recreation that preserves its trusted principal, the agent authenticates again under the same AEN Agent
  ID; (b) after a supported relocation by origin change, discovery returns the same AEN Agent ID (no Google
  resource ID, SPIFFE identity or other provider identifier replaces it), and the agent is not discoverable
  until fresh DNS verification succeeds; (c) a workload that only claims the ID in configuration, an Agent
  Card or a message is not authenticated as the agent and changes no state; (d) an unbound replacement
  identity (a different principal or agent key) at the same origin, controlling its hostname, holding a
  valid certificate and claiming the ID, is rejected **as a caller** with the existing authentication error
  and no state change. Neither successful same-origin rebinding nor caller-side detection of a replaced
  server is tested or required: both are deferred pending OD-8.
- **SC-020**: The component inventory lists every external service with its release stage; no Preview or
  Limited Preview item is marked required, and the demonstration run depends on none. (FR-042)
- **SC-021**: (a) Every stateful component (Registry database, Market Agent store, Personal Agent store)
  keeps its records across a restart and a redeployment on the selected hosting. (b) For the **Market
  Agent's order and inventory store only**: stock is unchanged by restart or redeployment, and of two
  concurrent orders for the last unit exactly one succeeds. (c) The recorded hosting of each SQLite store
  is persistent, local and single-instance. (FR-043)
- **SC-022**: A correct owner-controlled TXT proof permits verification; a missing and an incorrect proof
  each fail it, with no activation; and an Agent Card whose interface does not match the verified origin is
  refused, as is a non-443 or non-HTTPS origin; a passing proof leaves the verified origin and the Agent
  Card authority identical. Automated tests use offline fixtures or controlled test adapters; the public DNS proof is
  checked in the owner-initiated LIVE demonstration. (FR-004, FR-007, FR-009, FR-035)
- **SC-023**: With the OD-2 mechanism, an authorized identity from outside the Market Agent's own
  deployment is accepted and recorded as the correct canonical AEN Agent ID; an invalid identity, an
  untrusted source and a validly authenticated identity that is unmapped or mapped to another agent are
  each rejected with no state change. A sender that is no longer `ACTIVE` is rejected once the documented
  window passes, and an altered credential or signed request is rejected. Automated tests use offline
  fixtures; the external identity itself is exercised in the owner-initiated demonstration. (FR-015,
  FR-016, FR-018)
- **SC-024**: For each documented timeout, retry limit and clock-skew tolerance, a test that exceeds it
  observes the defined refusal; and a change of trust configuration is visible in events. (FR-016, FR-027)
- **SC-025**: Against offline fixtures, a redirect, a non-global address, an oversized response, a stalled
  response, an invalid certificate and an invalid Agent Card are each refused, and a set proxy environment
  variable is not used, by the Registry and agent
  fetch paths that apply. (FR-009, FR-023)
- **SC-026**: One successful operation on one machine is recorded as `truthLabel: LIVE` and `LOCAL_ONLY`;
  readiness alone, an attempted request, a timeout and an unsuccessful response each produce no
  `REMOTE_VERIFIED`; a successful remote A2A operation is `REMOTE_VERIFIED` only with every FR-038 field and
  evidence from both sides; and no export contains a secret. (FR-028, FR-038)
- **SC-027**: In the LIVE run, the seller verifies both the Personal Agent's Google Agent Identity and its
  `AEN-Signature`, both resolving to one AEN Agent ID, and the evidence shows it. A valid token with a wrong or
  unmapped subject, a valid token without a valid signature, and an altered request are each refused with no
  state change. (FR-046, FR-047, FR-048)
- **SC-028**: For each of a negotiation message and an order message, a missing required extension, a card
  without `AEN-Signature`, an endpoint mismatch or an unavailable card results in no A2A request and a bounded
  buyer-only reason. (FR-022, FR-024)

## Assumptions

- The LIVE demonstration needs independent infrastructure (§2). Whether its two environments must be operated
  by different people is not assumed either way (OD-3). SC-008 separately requires a person who did not build
  the system.
- Operators can obtain a DNS name they control and a publicly trusted TLS certificate for it; the
  mechanism is theirs (OD-3).
- The Registry will be hosted somewhere reachable from the internet for the verification run (OD-3).
- The existing Registry owner authentication (OIDC) is sufficient for the owner to authorize an agent's
  public key once a real provider supplies the tokens (OD-1). The key binding itself does not exist yet.
- Verifying against real services is an **owner-run** activity outside automated tests, recorded as
  evidence (FR-035).
- Node 26.13.1 and the repository's existing build and start commands remain the runtime for agents;
  how they are supervised on a host (service manager, container, process manager) is a plan-level detail.
- The final LIVE demonstration's other prerequisites (C-016) are unchanged; this feature supplies the
  hosting, trust and connectivity prerequisites.

## 8. Risks

| ID | Risk | Mitigation direction |
|---|---|---|
| R-1 | Signed requests (D-054) do not exist yet; until the prerequisite feature (D-055) is delivered only the D-036 issuer mechanism exists | Deliver the prerequisite before Feature 004 implementation |
| R-2 | A real OIDC provider's token lifetime and claims may not suit the Registry's one-audience, one-JWKS-URL verifier or the CLIs' static credential | Choose provider (OD-1) against these constraints; design an expiry story (FR-013) |
| R-3 | The Registry has never run in a production-like profile with real DNS, OIDC and HTTPS; latent defects are likely | Treat FR-006 as real work; run the readiness check early |
| R-4 | Real DNS propagation, certificate issuance and rate limits make verification slow and flaky | Owner-triggered attempts with existing limits; runbook with waits and checks |
| R-5 | Agents behind NAT/corporate firewalls cannot take part | Out of scope; document the requirement; defer relay patterns |
| R-6 | Clock skew between independent hosts breaks signature validity windows and other timed windows | Explicit tolerance, skew diagnostics, documented NTP expectation |
| R-7 | Presenting a local or merely configured setup as remote communication | Separate deployment statuses; `REMOTE_VERIFIED` only with run evidence; records never rewritten |
| R-8 | Real services cannot be used in automated tests, so the headline claims rest on an owner-run procedure | Record evidence, keep the procedure repeatable, extend the secret sweep to it |
| R-9 | Scope creep into deployment automation, orchestration or relays | §7 and §11 gates; every component justified against a named FR |
| R-10 | Operating costs or accounts for a public host and domain | No paid resource is created by this specification; any such step needs explicit owner authorisation |
| R-11 | Google-first choices leak provider-specific assumptions into the AEN core | FR-040 to FR-042; dependency review (SC-011) |
| R-12 | SQLite state is lost or corrupted on an unsuitable hosted runtime | FR-043; decide OD-6 before planning deployment |
| R-13 | Firebase's documented key endpoint (X.509 certificate map) may not work with the Registry's JWKS verifier | Verify compatibility before OD-1 can rely on it |
| R-14 | Preview features or undocumented behaviour change under the demonstration | Keep them optional (FR-042); re-check sources before planning |
| R-15 | A stolen agent private key allows impersonation until the key is effectively revoked | Protected key storage; audited removal; revocation, rotation and recovery as defined in the D-055 specification (not implemented) |
| R-16 | The Registry is the key-binding authority: whoever controls it can substitute a key | Document the trust assumption; acceptance for the LIVE demonstration is open |
| R-17 | A2A v1.0.1 compatibility of the D-056 design is validated only with the tested Python SDK (D-057, gate passed). Other A2A implementations, TLS and proxies, separate hosts and the other limitations listed in D-057 are untested, and the SDK does not implement the design without add-on code | Keep D-057's limitations visible; test them in the prerequisite feature and before relying on another implementation |

## 9. Deferred items

Relay or outbound-initiated connectivity for restricted networks; a commerce-registry service;
reputation; multi-issuer federation beyond what OD-2 needs; automated provisioning and certificate
renewal tooling; monitoring and alerting; high availability; the production-like hardening listed under
Future Work.
Also deferred (proposed, pending OD-8): same-origin identity rebinding with its owner authorization, and
caller-side verification of remote endpoint identity continuity.
Also deferred: a one-way Google Agent Registry projection, Agent Gateway
integration, ADK integration, and the future directions in §14.

## 10. Observability

Remote-specific outcomes (authentication rejected by reason class, card check failed by reason class, certificate
or connectivity failure by reason class, readiness result) are recorded as events on the agent or
Registry that observes them, using the existing event model, secret-free, with truth labels unchanged (§4).
The timeline continues to show negotiation and order events; the readiness report and evidence export
are additive.

## 11. Component justification gate

The plan must justify each component against the demonstration goal. Candidates raised by this
specification and their default status:

| Candidate | Serves | Default |
|---|---|---|
| Registry production run shape and documented deployment | FR-006 | **Required** |
| Preflight readiness check and run evidence export | FR-029, FR-038 | **Required** |
| Owner-credential expiry handling | FR-013 | **Required** (shape open) |
| Signed-request authentication and Registry key binding (D-054) | FR-015, FR-016, FR-018 | **Required**; delivered by the prerequisite feature (D-055) |
| TLS termination component (reverse proxy or in-process) | FR-003, FR-004 | Required capability; implementation is a plan-level choice |
| Container images or process supervision | FR-001, FR-040 | Depends on the target (OD-4): Cloud Run needs an image (no Dockerfile required); a VM can run native processes; orchestration is not required |
| External load balancer (where Cloud Run is selected) | FR-003, FR-004 | Conditional on the deployment model; paid, needs authorisation |
| Deployment automation (scripts, IaC) | FR-037 | **Not included** unless OD-5 approves it |
| Message broker, relay, API gateway | — | **Rejected** (no FR needs it; FR-026) |

## 12. Open architectural and owner decisions

Per project rules these are classified and **not resolved by this specification**. The recommendation in
each is a **proposal**, labelled as such, and becomes a decision only when the owner accepts it.

| Decision | Question | State |
|---|---|---|
| OD-1 | Which OIDC provider authenticates human owners? | Unresolved |
| OD-2 | Which agent-to-agent issuer and trust model? | **Approved: D, signed requests** (direction; not implemented) |
| OD-3 | Who owns the Registry, domains, certificates and infrastructure? | Unresolved |
| OD-4 | What is the minimum deployment model? | Unresolved (proposal) |
| OD-5 | What is the minimum repeatable LIVE demonstration? | Unresolved (proposal; journey and placement approved, D-053) |
| OD-6 | How does the Market Agent persist data on hosted runtimes? | Unresolved |
| OD-7 | Must a non-Google participant take part? | **Approved: A, required** |
| OD-8 | Are same-origin identity rebinding and caller-side endpoint identity continuity added now or deferred? | Unresolved (recommended: defer) |
| OD-9 | Where does the Google Cloud agent run, given that Agent Identity on Cloud Run is Preview and FR-042 forbids a mandatory Preview dependency: another runtime, or a stated exception? | Unresolved |
| OD-10 | Is the Google identity verified on every request, and is a request without it refused? | Unresolved (proposed: yes to both, for the demo's Google-hosted agent) |
| OD-11 | Where is the subject-to-AEN-Agent-ID mapping stored, and who may change it, including after a workload is recreated? | Unresolved |
| OD-12 | Which feature delivers the Google identity integration: the prerequisite feature, this one, or another? | Unresolved |

### OD-1 — OIDC provider for real owner identity  `[NEEDS CLARIFICATION]`

*Classification: decision required (security; affects FR-011, FR-013, R-2).*

The Registry verifies one audience, one JWKS URL and an issuer allowlist, with asymmetric algorithms
only. Owner CLIs currently hold a static credential.

| Option | Description | Trade-offs |
|---|---|---|
| A | A hosted general-purpose identity provider (social/enterprise login with a free tier) | Fast, real identity, no operation burden; third-party dependency and account; token lifetime and audience configuration vary; demo-grade rather than AEN-owned |
| B | A self-hosted open-source OIDC server run by the project owner | Full control, no third party; adds a service to deploy and secure, which conflicts with the "avoid new services" constraint unless justified |
| C | An identity provider the owner's employer or organisation already operates | Strongest "real" claim and no new infrastructure; depends on organisation policy and on being able to add an audience and a client |
| D | **Google-native:** Firebase Authentication or Identity Platform (a specific case of A) | Fits the Google-first objective. ID token: issuer `https://securetoken.google.com/<projectId>`, audience = project ID, subject = Firebase UID, RS256, about one hour; default verification does not check revocation. The documented key endpoint is an X.509 certificate map, and **compatibility with the Registry's `createRemoteJWKSet` verifier was not established** |

Neither Firebase nor Identity Platform is selected. Whatever is chosen authenticates **human owners**
only and stays separate from agent-to-agent authentication (FR-014).

*Proposal (not a decision):* **A or C**, whichever the owner can use without operating a new service,
chosen after checking that it can issue tokens with a configurable audience and a stable `sub`.

### OD-2 — Agent-to-agent token issuer and trust  *(APPROVED / RESOLVED: option D)*

*Classification: owner decision (security and architecture), approved 2026-12-22; affects FR-015, FR-016,
FR-018, FR-019, FR-041, SC-003, SC-019, SC-023. Recorded in D-054.*

**Decision:** option D. AEN agent-to-agent authentication uses an AEN-specific HTTP Message Signatures
(RFC 9421) profile, with owner-authorized public keys bound to AEN Agent IDs in the Registry and no mandatory
token issuer. The required properties are listed in FR-018.

- This approves the **architectural direction, not implementation**. The code still uses D-036.
- Seller responses are **not** thereby signed. TLS remains required.
- Endpoint identity continuity and same-origin rebinding are **not** solved (OD-8).
- Whoever holds a private key can act as that agent until the key is effectively revoked.
- The Registry is the authoritative identity-to-public-key binding authority. AEN is not made trustless or
  decentralized.
- Delivering this needs changes to Features 001 and 002, and to Feature 003 authentication documentation.
  D-054 did not authorize them; **D-055 does, only for the separate prerequisite feature**. FR-024 and D-053
  still apply to Feature 004.

Today a local issuer holds an in-memory key and the Market Agent trusts one configured issuer URL. The options
considered:

| Option | Description | Trade-offs |
|---|---|---|
| A | **AEN-hosted issuer** run as a public service by the project owner; every Market Agent operator configures that issuer URL | Smallest change; one trust anchor; but operators trust the AEN operator, the issuer sees owner credentials it forwards to the Registry, key rotation on restart must be solved |
| B | **Operator-hosted issuer** per operator or per agent; Market Agents trust a configured list | No central anchor; needs multi-issuer trust configuration and a way to learn which issuers to trust; larger change |
| C | **The OIDC provider issues agent tokens** (for example client-credentials style) | Reuses a real provider and avoids a custom issuer; depends on provider features, per-agent audience and AEN Agent ID claims, and may blur owner and agent identity |
| D | **Issuer-less: agents sign their own requests** with a key bound to the AEN Agent ID (for example published through the Registry-verified Agent Card); the Market Agent verifies it | No issuer to host or trust; adds key publication, rotation and proof-of-possession design to Features 001–002; the largest change |
| E | **Google-native workload identity:** Google Agent Identity for Google-hosted agents | SPIFFE-based identities, 24-hour X.509 certificates with automatic rotation, documented public discovery/JWKS endpoints. Trust domains are organization/project scoped; trust between independently operated organizations is **not documented**; recreating a workload can create a new principal. Recreation is supported only where the trusted principal is preserved (FR-041). Cannot be mandatory for independent agents |

*Constraint from OD-7 and D-053:* in the LIVE demonstration a caller in Google Cloud is verified by a Market
Agent outside it, so the selected mechanism must work across that boundary. AEN contracts must not require a
Google identity of independent agents (US8 scenario 2).

Agent Identity Auth Manager (2-legged and 3-legged OAuth, API keys) is **not assumed** to solve trust
between independent agents.

**Trust requirements (FR-018) across the candidate approaches.** A comparison for the decision, not a
selection. "To establish" means this specification has no verified answer.

| Requirement | Issuer-signed JWT (A, C) | Operator-hosted issuers (B) | Google workload identity (E) | Signed requests, no central issuer (D) |
|---|---|---|---|---|
| Authenticated sender | Token signature from the trusted issuer | Signature from one of several configured issuers | Provider-issued credential | Request signature verified with a trusted public key |
| Binding to AEN Agent ID | `sub` (D-036) for A; to establish for C | `sub`, plus a rule for which issuer may assert which IDs | Explicit owner-authorized mapping from the provider identity | Owner-authorized key-to-ID binding |
| Request integrity | A bearer token does not cover the body; relies on TLS | As for A | Depends on how the credential is presented; to establish | Signature over the defined request parts, including the body |
| Audience and context | `aud` | `aud` | To establish across organizations | Signed target and time window |
| Replay | A token is reusable until expiry; idempotency must block a second state change | As for A | To establish | Signed freshness values and a record of those seen, plus idempotency |
| Key replacement and revocation | Issuer keys; no immediate revocation today | Per issuer | Provider rotation; revocation to establish | Owner-authorized replacement; cached-key window to define |

**Reference approach, not adopted: Visa Trusted Agent Protocol (TAP).** Per the owner's review of Visa CLI
and TAP, TAP authenticates agents with cryptographically signed HTTP requests using HTTP Message
Signatures (RFC 9421) rather than requiring a central JWT issuer for every interaction. It is a reference
for option D, supplied by the owner and **not independently verified here**. AEN does not adopt Visa's
directory as its Registry, does not assume Visa's implementation is fully decentralized, adds no Visa
dependency, does not implement TAP in Feature 004, and does not conflate TAP with MPP, AP2 or x402.

**Outcome:** D is approved. A, B, C and E were not selected. Two hybrids raised in the review were also not
selected: an issuer that authenticates agents by their registered key (F1), and the same with DPoP-bound
tokens checked against the Registry key (F2). TAP is not adopted; using RFC 9421 does not implement it.

**Delivery (D-055):** a separate prerequisite Identity & Security feature, before Feature 004
implementation, with a mandatory A2A v1.0.1 compatibility gate before its planning: the profile is declared
through a versioned, required AEN-specific Agent Card extension if that is the compatible approach (RFC 9421
is not a native A2A `SecurityScheme`), its interaction with card security declarations, extension negotiation
and required-extension behaviour is confirmed, and it is tested against an independent A2A implementation.
That gate is **passed** for the tested Python SDK (D-056 design, D-057).

**Still open:** whether the Registry operator is accepted as root of trust for the LIVE demonstration; who
operates it (OD-3); the OIDC provider (OD-1).

### OD-3 — Ownership of the Registry, domains, certificates and infrastructure  `[NEEDS CLARIFICATION]`

*Classification: decision required (scope and operations; affects FR-001, FR-003, FR-006, SC-008).*

Someone must host a public Registry (with its database; no token issuer is required under D-054), at least
one Market Agent, and a Personal Agent, each with names and certificates.

| Option | Description | Trade-offs |
|---|---|---|
| A | The project owner hosts the Registry; a second independent party hosts the Market Agent | Most convincing independence; needs a willing second party and a coordination runbook |
| B | The project owner hosts everything on separate accounts, hosts and domains that share no infrastructure | Fully controllable and repeatable; independence is demonstrated by separation, not by a different person |
| C | A hybrid: owner hosts Registry and one agent; a volunteer or colleague hosts another agent | Between A and B; depends on availability |

*Constraint from OD-7 and D-053:* the Market Agent runs in an external non-Google environment independently
operated from the primary Google Cloud environment, and the Personal Agent runs in Google Cloud. Whether the
external operator must be a different person is still part of this decision.

Google Cloud hosting is a candidate under any of these options, given the Google-first objective. Also
needed from the owner: which DNS names, who pays for any host or domain (no paid resource is
created by this specification), and whether the Registry is to be left running after the demonstration.

### OD-4 — Minimum deployment model for an independently operated agent  *(proposal)*

*Classification: implementation detail with a recommendation.*

*Proposal:* an agent is "independently deployable" if one operator can deploy it from the repository to
a selected target, with a public hostname and TLS where it needs inbound access, using only that agent's
own configuration and store, with no other AEN component on the same host or instance. The terms are kept
apart:

| Term | Meaning | In this proposal |
|---|---|---|
| Native process deployment on a VM | Node processes run directly on the host | Allowed |
| Cloud Run deployment | Managed runtime that runs container images | Allowed where the component's persistence fits (FR-043) |
| Container image packaging | Producing an image | Needed for Cloud Run; may be done by Cloud Build and Buildpacks from source |
| Dockerfile authoring | Writing and maintaining a Dockerfile | **Not mandatory** |
| Container orchestration | Operating a scheduler or cluster yourself | Self-managed orchestration is **not mandatory** |

The deployment model uses native processes or managed containerization according to the selected target.
TLS termination and process supervision follow the target; the runbook documents one verified
arrangement. IaC is not required. Cloud Run source deployment is described in
https://docs.cloud.google.com/run/docs/deploying-source-code and
https://docs.cloud.google.com/run/docs/overview/what-is-cloud-run (checked 2026-12-19; no build of this
repository was tried).

### OD-5 — Minimum requirements for a repeatable LIVE demonstration  *(proposal)*

*Classification: decision required to confirm; proposed default below.*

**Approved (D-053), no longer part of the proposal:** one Personal Agent in Google Cloud and one Market Agent
in an external non-Google environment complete discovery, negotiation with a counteroffer, order placement,
status and cancellation in one run, with evidence that the operations crossed the boundary (§2, SC-004,
SC-011).

**Already binding (D-042, C-016), not reopened by this decision:** real DNS TXT ownership verification, real
HTTPS endpoints and real owner OIDC identity (which provider is OD-1). The agent authentication mechanism is
decided separately (OD-2, D-054).

**Still proposed, not decided as part of this definition:** (1) a public HTTPS Registry in a production-like
profile; (2) the preflight reporting `READY` before the run; (3) an exported evidence record; (4) a runbook another person can follow. Real-network verification is an owner-run procedure; automated tests stay offline
(FR-035). Deployment scripts are **not** included unless the owner approves them for repeatability.

**Still open:** how repeatability is shown (including the role of the second operator of SC-008), whether the
database check of SC-018 belongs to this definition, and the deployment and runbook requirements.

For SC-008 in a shared Registry, the §2 seller-selection behaviour means a second operator's Market Agent is
not selected while an earlier-registered qualifying one is `ACTIVE`. Possibilities, none selected: the second
operator takes the buyer role against the demonstration's Market Agent; runs as seller against a separate
Registry instance (US7 currently says the shared Registry); or the earlier agent is deactivated, which is
permanent.

### OD-6 — Market Agent persistence model for hosted runtimes  *(proposed decision, unresolved)*

*Classification: decision required (architecture; affects FR-001, FR-040, FR-043, D-037).*

| Option | Description | Implications |
|---|---|---|
| A | **The Market Agent runs on a VM with persistent storage** (one process, one writer) | The existing SQLite model is unchanged, with D-037, D-050 and Feature 002–003 behaviour. Feature 004 can be delivered with **no persistence adapter**. The operator looks after the disk and backups; no horizontal scaling |
| B | **Persistence abstraction and PostgreSQL adapter** | **Outside Feature 004 implementation scope.** A separate persistence feature, with equivalent transaction, concurrency and idempotency guarantees, must precede any Cloud Run deployment of the Market Agent. Until then the Market Agent must use a compatible persistent runtime (FR-043) |

Under D-053 the LIVE Market Agent runs outside Google Cloud; how it persists data there is still this
decision.

Registry and Market Agent hosting are independent choices. For example, the Registry API may run on Cloud
Run with Cloud SQL while the Market Agent runs on a VM with persistent SQLite. No option is selected.

### OD-7 — Must the LIVE demonstration include a non-Google participant?  *(APPROVED / RESOLVED: option A)*

*Classification: owner decision (scope), approved 2026-12-22; affects FR-040, US8, SC-008, SC-011, OD-2 to
OD-6. Recorded in D-053.*

**Decision:** a non-Google participant is **required**.

- The LIVE demonstration includes at least one AEN agent in a second, external non-Google environment,
  independently operated from the primary Google Cloud environment.
- It proves actual remote A2A communication between an agent in the primary Google Cloud environment and an
  agent in the external environment.
- The external participant has its own hosting environment, domain and verified AEN identity.
- Google Cloud remains the primary GDE environment. The AEN infrastructure is not distributed across
  clouds; only the external participant needs to run in the second environment.
- The OD-7 approval did not prescribe the external participant's role. The demonstration target approved
  afterwards does: the Market Agent is external and the Personal Agent is in Google Cloud (§2, D-053).
- This is a mandatory LIVE demonstration requirement, not only a documented portability capability.

**Rationale** *(as understood from the decision; the owner may amend it):* independent, cloud-agnostic
operation (D-004) is demonstrated rather than only documented, while Google Cloud stays the primary
environment.

| Option | Description | Outcome |
|---|---|---|
| A | A non-Google participant is required | **Approved** |
| B | Not required; portability documented and checked without it | Rejected |

### OD-8 — Identity lifecycle: rebinding and endpoint continuity  *(proposed decision, unresolved)*

*Classification: decision required (security; affects FR-041, SC-019, Feature 001 contract).*

**What exists:** a same-origin change returns 400 (Feature 001, C-018), an ACTIVE agent is re-verified
only by changing its origin, and there is no workload binding record. Deactivation is permanent. An agent
authenticates as a caller with its owner's credential (D-036, implemented today), and callers recognise a Market
Agent by its verified origin and TLS. D-054 approves a Registry-bound agent key as the target, not yet
implemented. Rotation and recovery of that key are defined in the [D-055 specification](../identity-security/D-055-direct-signed-requests-technical-specification.md); they do not
rebind a workload or provider identity.

**Two concerns are covered:**

1. **Same-origin identity rebinding and owner authorization:** how an authenticated owner authorizes a new
   identity for an existing agent at the same origin, and how the old one stops being accepted.
2. **Caller-side verification of remote endpoint identity continuity:** how a caller confirms that the
   server at a verified origin still represents the expected canonical AEN Agent ID.

**Consequences and limitation:** origin verification and TLS authenticate the hostname and the connection;
they do not independently prove that the server still represents the expected canonical AEN Agent ID.
**Feature 004 does not implement cryptographic endpoint identity continuity.** A replacement server that
controls the same verified hostname and holds a valid TLS certificate may still be accepted by callers that
rely only on origin and TLS validation, without any Registry step. A previous workload that still holds an
unexpired owner credential can also still obtain tokens, and the Registry cannot revoke one workload. Under
the D-054 target, any workload holding a copy of the agent's private key can act as that agent.

| Option | Description | Implications |
|---|---|---|
| A | Address both concerns in Feature 004 | Needs an owner-authorized Registry binding lifecycle, relying-party updates and defined invalidation of old credentials; an approved Feature 001 contract amendment; FR-041 and SC-019 would be revised |
| B | Defer both to a future identity lifecycle/security feature | No Feature 001–003 contract change; FR-041 and SC-019 apply as written; same-origin replacement is unsupported and the limitation above remains; relocation by origin change still works |

*Proposed direction (recommended by the owner, **not yet approved**):* **B**.

**Reason:** they need a new owner-authorized Registry binding lifecycle, relying-party updates and
carefully defined invalidation of old credentials.

**Future scope:** a separate identity lifecycle/security feature (no feature number assigned).

In either case, already issued tokens remain valid for up to the documented window (D-036: up to 360
seconds), and no immediate revocation is claimed.

## 13. Further assumptions and boundaries recorded for review

- **Inbound reachability:** the Market Agent, the Registry and any token or key source must be publicly
  reachable. The Personal Agent accepts no A2A calls, but its Agent Card must be fetchable over HTTPS at
  its verified origin when the Registry verifies it.
- **Agents that cannot accept inbound connections** (NAT, strict firewalls) are not supported by this
  feature; supporting them needs a relay or outbound-initiated pattern that `DEPLOYMENT_MODELS.md` marks
  as unselected, and it would conflict with FR-026 unless carefully bounded. Deferred.
- **Label authority:** the proof label is derived by the Registry from how the proof was obtained;
  preflight statuses come from checks performed at that moment; `REMOTE_VERIFIED` comes only from run
  evidence. A status is a statement about evidence at a time, not a permanent property.
- **Interaction with Feature 003:** no order, stock or negotiation behaviour changes; only the network
  they run across.

## 14. Last City compatibility and inherited limitations

Last City is a separate product in which users create and develop AI agents that take part in battles,
missions, interactions and marketplace and economic activities. It keeps its own game engine, rules,
authoritative game state, game economy and real-time gameplay infrastructure, all outside the AEN core.

The limitations below are inherited. Feature 004 does not change the decisions behind them, and the
future directions are **not** Feature 004 requirements or tasks.

| Existing decision / constraint | Feature 004 treatment | Future direction |
|---|---|---|
| D-037: SQLite per agent | Address only if the selected hosting requires it (OD-6); otherwise document | Persistence abstraction and PostgreSQL |
| D-043: one process per agent | Document and defer | Multi-agent hosting |
| D-012 / D-013: one ACTIVE agent per DNS-verified origin | Document and defer | Many agents per verified origin |
| D-036 / D-044: current issuer and in-memory signing key | Define trust boundaries without silently changing the issuer | Durable multi-issuer trust and key rotation |
| Per-agent event storage and export | Document and defer | Event outbox and analytics |
| Request/response-only A2A | Document and defer | Separate real-time communication |
| Single owner `(iss, sub)` model | Document and defer | Multi-user, tenant and organization ownership |

## 15. Google integration boundaries and research findings

**Boundaries**

- The **AEN Registry is authoritative** for the canonical Agent ID, ownership and DNS proof.
- **Google Agent Registry** is a possible future **one-way** governance projection from AEN.
- **Google Agent Identity** is the identity integration of the initial demonstration (D-058). It is not
  required of external agents and does not replace `AEN-Signature`.
- **Agent Gateway** is optional and currently has Preview limitations.

**Agent Identity re-checked 2026-12-22** against official pages; see
[Google Agent Identity](../../docs/architecture/GOOGLE_AGENT_IDENTITY.md). Enabling it on Cloud Run is
**Preview**, which conflicts with FR-042 (OD-9). Where that document and the table below differ, it is newer.

**Source of the other findings:** a separate research conversation, supplied by the owner on 2026-12-19. The
report itself is not in this repository, and the sources were **not re-checked** while editing this
specification (except the two Cloud Run deployment pages cited in OD-4). "Not documented" means the report found no documentation, not that the capability is
impossible. Re-check before planning.

| Topic | Documented (per report) | Not documented / not established |
|---|---|---|
| Google Agent Registry | GA announced 2026-06-18; manual registration of external A2A agents by card URL or JSON; A2A v1.0 (validated against v1.0.1) and v0.3; IAM project/folder/organization scope; cross-project discovery only within configured management boundaries; 100 agents per project; manual registrations need explicit lifecycle management | Public or cross-organization discovery; dedicated arbitrary AEN metadata fields. No DNS ownership verification found |
| Google Agent Identity | GA announced 2026-04-22; external OIDC token verification for Cloud Run/GKE agents announced GA 2026-11-23; SPIFFE identities; 24-hour X.509 certificates, auto-rotated; public discovery/JWKS endpoints; organization/project trust domains; recreating a workload can create a new principal | Cross-organization and independently operated agent trust |
| Agent Identity Auth Manager | GA announced 2026-08-22; 2-legged and 3-legged OAuth, API keys | That it solves AEN's independent-agent trust model |
| Agent Gateway | GKE inbound/outbound Preview; Cloud Run inbound Preview, outbound Limited Preview; cross-cloud Limited Preview | Stage of some Agent Runtime governance capabilities differs or is undocumented |
| A2A | Official v1.0.1 release; the AEN version pin is preserved | Exact wire interoperability (needs an integration test) |
| Google ADK TypeScript | Official SDK exists; currently depends on an A2A 0.3 SDK line. `@a2a-js/sdk` is a more natural candidate for a direct v1.0 test | v1.0.1 compatibility (needs an integration test) |

**Sources**

- Agent Registry:
  https://docs.cloud.google.com/agent-registry/release-notes.md.txt ·
  https://docs.cloud.google.com/agent-registry/a2a-protocol.md.txt ·
  https://docs.cloud.google.com/agent-registry/manual-registration.md.txt ·
  https://docs.cloud.google.com/agent-registry/roles-permissions.md.txt ·
  https://docs.cloud.google.com/agent-registry/quotas.md.txt
- Agent Identity:
  https://docs.cloud.google.com/iam/docs/release-notes ·
  https://docs.cloud.google.com/iam/docs/agent-identity-overview ·
  https://docs.cloud.google.com/iam/docs/auth-agent-own-identity-external ·
  https://docs.cloud.google.com/kubernetes-engine/security/about-agent-identity
- Auth Manager:
  https://docs.cloud.google.com/iam/docs/auth-manager-overview ·
  https://docs.cloud.google.com/iam/docs/auth-with-2lo-v2 ·
  https://docs.cloud.google.com/iam/docs/auth-with-3lo-v2
- Agent Gateway:
  https://docs.cloud.google.com/gemini/platform/govern/gateways/agent-gateway-overview.md.txt
- Cloud Run and load balancing:
  https://docs.cloud.google.com/run/docs/deploying-source-code ·
  https://docs.cloud.google.com/run/docs/overview/what-is-cloud-run ·
  https://docs.cloud.google.com/run/docs/mapping-custom-domains ·
  https://docs.cloud.google.com/load-balancing/docs/https/setting-up-https-serverless ·
  https://docs.cloud.google.com/run/docs/configuring/services/nfs-volume-mounts ·
  https://docs.cloud.google.com/run/docs/configuring/services/cloud-storage-volume-mounts
- Cloud SQL:
  https://docs.cloud.google.com/sql/docs/postgres/db-versions ·
  https://docs.cloud.google.com/sql/docs/postgres/extensions
- Firebase: https://firebase.google.com/docs/auth/admin/verify-id-tokens
- A2A and ADK: https://github.com/a2aproject/A2A/releases ·
  https://a2a-protocol.org/latest/specification/ · https://github.com/google/adk-js ·
  https://github.com/a2aproject/a2a-js
