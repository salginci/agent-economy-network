# Research: Feature 008

## R1. Can one agent buy and sell with the existing SDK?

**Verified at runtime** on 2026-12-27 at `dc54702` with a throwaway probe (not committed): real Registry and
PostgreSQL in a container, simulated sign-in and DNS, signed requests over loopback, all agents **in one test
process**. 7 of 7 passed.

| Probe | Result |
|---|---|
| A1 One card with the seller skill plus four extra skills activates and is found by each skill | Passed |
| A2 The assistant buys: quote, accept, order, status, cancel | Passed |
| A3 The same assistant, same key, sells to another agent | Passed |
| A4 Buying and selling at the same time | Passed |
| A5 `selectSeller` excludes itself, in search and by explicit ID | Passed |
| A6 A seller advertising only `commerce-negotiation` | **Not selectable** (`NOT_A_SELLER`); status says it cannot receive |
| A7 Negotiation and order with that seller, quoting by ID | Passed |

Read from code and consistent with A2–A4: `createBuyer` takes the Agent ID, key ID and signer; `createSeller`
takes the Agent ID and creates no identity; neither creates keys or registrations. Buyer state is the
`Session` object held by the caller; seller state is the handlers, message store and nonce store. They share
nothing, so there is no state to reconcile.

**Unverified at planning time (since covered by tests, see checklists/acceptance.md, except outside loopback):** `serve` and `buy` as two processes on one data directory (the existing buyer example works
this way, but not next to a receiver); restart behaviour; two purchasers for one item; the limits; anything
outside loopback. Tasks T006, T012 and T014 cover these.

## R2. Skill identifier

**Decision:** add `commerce-negotiation` beside `grocery-price-negotiation`; the SDK accepts either where it
identifies a seller, and keeps the old one as the default.
**Why:** owner requirement; A6 shows the SDK needs the change; D-070 conflict 3 proposed adding, not renaming.
**Where it is hardcoded:** `card.ts`, `selection.ts` (two places), `identity.ts`. The negotiation and order
extensions, payloads and signatures do not mention it (A7).
**Rejected:** renaming (breaks registered agents, `services/agents` and Feature 002 contracts); accepting any
skill identifier (too loose: the identifier states which contract the agent speaks).
**Needs:** decision record D-071 at implementation, since it adds a protocol identifier.

## R3. How the owner buys while the agent serves

**Decision (clarification):** a `buy` command beside `serve`, sharing settings, key and data directory. Only
`serve` receives, so one receiver per Agent ID (D-064) holds.

## R4. Where limits are enforced

**Decision:** in the example, in one module, before each commitment. A general `ActionPolicy` is Phase 4.
**Already done by the SDK:** agreed terms must equal the buyer's offer or counteroffer, product and quantity;
an order response must equal the agreement. So the buyer example checks price limits before `counter`,
`accept` and `placeOrder`.

## R5. One program, configured by role

**Decision:** one assistant program; the laptop shop and the purchaser are the same program with other
configuration files.
**Why:** it shows Buyer and Seller as configurations of one Agent model, and avoids two more programs. The
existing buyer and seller examples stay unchanged (their catalog and strategy are oat-specific).

## R6. Demo tags

The shop uses tag `laptops-new` and the assistant's selling skill `laptops-used`. With a shared tag, the
purchaser could pick the shop, because the lowest Agent ID wins (D-065).

## R7. Order management as buyer

A `Session` is not persisted. The `buy` command places the order, reads its status and, with `--cancel`,
cancels it, in one run. Persisting sessions is out of scope. A seller cannot create or cancel an order; it
answers the buyer's order requests.

## R8. A busy seller (found during implementation)

A seller takes about 2 calls per second from one owner (D-066). Two purchases at once by one owner went over
that and failed with `SELLER_UNAVAILABLE: HTTP 429`.
**Decision:** the assistant's buyer waits one second and calls the `resend` the SDK already gives, which sends the
identical message, at most 5 times. The receiver's limits are unchanged.
**Note:** the existing buyer example does not do this.
