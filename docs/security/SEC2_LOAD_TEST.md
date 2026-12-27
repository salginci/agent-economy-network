# SEC-2 local load test

**SEC-2 is not fixed.** This records how one receiver behaved in one controlled run, on one machine.

Raw results: [sec2-2026-12-27.json](load-test/sec2-2026-12-27.json). Harness: `scripts/load/sec2.mts`.

```sh
npm run loadtest:sec2 -- --out results.json      # about 15 minutes; needs a clean local state
```

## Setup

- One run on darwin arm64, 12 CPUs, Node v26.13.1, 60 s of load per scenario.
- The local Registry, worker and PostgreSQL, and the unmodified example seller, each a separate process.
  Everything, including the load generator, on the same machine over loopback.
- Source addresses are **simulated**: the seller trusts `127.0.0.1` as a proxy and each caller sets
  `X-Forwarded-For`.
- The seller is restarted before each scenario; known callers and registered attackers then make one
  accepted request before measurement starts.
- Legitimate callers are registered agents sending signed quote requests:
  - **Quiet known:** 3 owners, 1 agent each, one request per owner every 6 s.
  - **Busy known:** 1 owner, 2 agents, together one request a second.
  - **First contact:** 20 agents of 10 owners the seller has never seen, one every 2.5 s, retried twice.
- The unregistered flood is a third each of: unknown Agent ID, a real caller's ID with the wrong key, and a
  malformed signature.

## Attack traffic

| # | Scenario | Attack requests (per s) | Attacking owners / agents / sources | Attack responses |
|---|---|---|---|---|
| A | Normal traffic, no attack | — | — / — / — | — |
| B1 | Unregistered flood, 1 source | 11,997 (200) | — / — / 1 | 401: 4,128, 429: 7,868, ERR: 1 |
| B2 | Unregistered flood, 2 sources | 11,998 (200) | — / — / 2 | 401: 4,228, 429: 7,770 |
| B3 | Unregistered flood, 1000 sources | 29,993 (500) | — / — / 1000 | 401: 10,256, 429: 19,737 |
| B4 | Unregistered bursts, 1000 sources | 6,000 (100) | — / — / 1000 | 401: 2,073, 429: 3,927 |
| C1 | Registered flood: 3 owners, 5 agents each | 5,998 (100) | 3 / 15 / — | 200: 387, 429: 5,611 |
| C2 | Registered flood: 15 owners, 1 agent each | 5,999 (100) | 15 / 15 / — | 200: 814, 429: 5,185 |
| C3 | Registered flood: 30 owners, 1 agent each | 5,998 (100) | 30 / 30 / — | 200: 823, 429: 5,175 |
| D | 300 connections held open without a request | 300 connections | — / — / — | — |

## Legitimate traffic

"ERR" is a connection that failed without an HTTP answer. No 401 or 503 reached a legitimate caller.

| # | Quiet known: accepted | Busy known: accepted | First contact: first try | First contact: within 3 | Legitimate refusals (quiet; busy; first try) |
|---|---|---|---|---|---|
| A | 29/29 (100%) | 59/59 (100%) | 20/20 | 20/20 | —; —; — |
| B1 | 29/29 (100%) | 59/59 (100%) | 20/20 | 20/20 | —; —; — |
| B2 | 29/29 (100%) | 59/59 (100%) | 20/20 | 20/20 | —; —; — |
| B3 | 29/29 (100%) | 59/59 (100%) | 0/20 | 0/20 | —; —; 429: 20 |
| B4 | 29/29 (100%) | 59/59 (100%) | 20/20 | 20/20 | —; —; — |
| C1 | 29/29 (100%) | 59/59 (100%) | 20/20 | 20/20 | —; —; — |
| C2 | 28/29 (96.6%) | 17/59 (28.8%) | 20/20 | 20/20 | 429: 1; 429: 42; — |
| C3 | 22/29 (75.9%) | 14/59 (23.7%) | 20/20 | 20/20 | 429: 7; 429: 45; — |
| D | 18/29 (62.1%) | 36/59 (61%) | 12/20 | 14/20 | ERR: 11; ERR: 23; ERR: 8 |

## Latency and Registry lookups

Latency is of accepted requests only. Lookups are what the Registry counted for the seller.

| # | Latency quiet, ms (p50/p95/max) | Latency busy, ms | Registry lookups | Busiest 10 s (limit 300) |
|---|---|---|---|---|
| A | 21 / 30 / 32 | 18 / 27 / 29 | 108 | 19 |
| B1 | 17 / 24 / 41 | 15 / 25 / 32 | 237 | 39 |
| B2 | 19 / 25 / 26 | 16 / 22 / 26 | 337 | 55 |
| B3 | 20 / 25 / 31 | 17 / 25 / 28 | 347 | 56 |
| B4 | 20 / 25 / 28 | 18 / 25 / 27 | 181 | 35 |
| C1 | 17 / 25 / 28 | 16 / 24 / 35 | 495 | 79 |
| C2 | 15 / 20 / 22 | 16 / 20 / 20 | 879 | 144 |
| C3 | 17 / 22 / 30 | 18 / 28 / 28 | 879 | 144 |
| D | 20 / 43 / 43 | 18 / 34 / 38 | 68 | 19 |

## Resources and growth

CPU is the average share of one core; memory is the peak sampled resident size. PostgreSQL CPU and memory
were not measured. Database growth is in PostgreSQL pages, so small writes can show as 0.

| # | Seller CPU % / peak MB | Registry API CPU % / peak MB | Load generator CPU % | Registry log KB | Seller output KB | Seller data KB | Registry DB KB |
|---|---|---|---|---|---|---|---|
| A | 1 / 110 | 0 / 99 | 2 | 22 | 0 | 24 | 104 |
| B1 | 6 / 116 | 1 / 76 | 9 | 28 | 4 | 28 | 8 |
| B2 | 6 / 91 | 1 / 51 | 9 | 35 | 4 | 4 | 0 |
| B3 | 9 / 109 | 1 / 45 | 14 | 22 | 4 | 0 | 0 |
| B4 | 1 / 116 | 0 / 50 | 2 | 22 | 4 | 0 | 8 |
| C1 | 12 / 117 | 1 / 44 | 20 | 22 | 4 | 84 | 0 |
| C2 | 14 / 143 | 2 / 54 | 19 | 22 | 4 | 168 | 0 |
| C3 | 15 / 137 | 2 / 49 | 20 | 31 | 4 | 64 | 0 |
| D | 2 / 112 | 0 / 45 | 3 | 16 | 0 | 0 | 0 |

## What was measured

- **Floods from unregistered senders did not affect known callers** (B1 to B4): every request was accepted.
- **First contact failed completely under 500 requests a second from 1,000 sources** (B3, 0 of 20, all 429,
  also after retries). It succeeded under floods from 1 and 2 sources, and under bursts 10 s apart, where the
  callers could get in between bursts.
- **Registered attackers from 3 owners had no effect**, although they ran 15 agents (C1).
- **From 15 owners they did** (C2): the busy owner got 29% of requests accepted, a quiet one lost 1 of 29.
  **From 30 owners** (C3): busy 24%, quiet 76%.
- **300 idle connections** (D), from one host and with no credentials: quiet and busy callers got about 61%
  through and first contacts 12 of 20. The rest failed to get a connection.
- Registry lookups stayed far below the Registry's limit: at most 144 in 10 s.
- Seller CPU stayed at or below 15% of one core and peak memory at or below 143 MB.

## Practical operating limits

For one receiver with default settings. These read the results above; values between tested points are
**not** measured.

- Known callers who stay within one request per owner every 6 s were unaffected by every unregistered flood
  tested, and by 3 flooding owners.
- With 15 or more owners flooding, do not expect an owner to sustain more than the guaranteed rate, and at 30
  even quiet callers are refused at times.
- New callers cannot be counted on while many sources flood.
- A receiver reachable by untrusted networks needs a reverse proxy that limits connections per client. Set
  `AEN_TRUSTED_PROXIES` to it. No such proxy was tested.

## Not covered

A real network or real distinct addresses, TLS, runs longer than a minute, repeated runs, Linux, more than
one receiver, the Market Agent (its connection limit is 1024, not 256), and a flood aimed at the Registry
itself.
