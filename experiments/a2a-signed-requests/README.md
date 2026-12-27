# Experiment: AEN signed requests with A2A v1.0.1

**Throwaway evidence. Not production code, not a contract, and not a reusable library.** Nothing here is
imported by `services/`. It is the evidence for the pre-planning gate of D-055, **recorded as PASSED in D-057**
(`docs/decisions/ARCHITECTURE_DECISIONS.md`) for the tested versions only, not for all A2A implementations.

## Run

    ./run.sh

Exits `0` only if every check passes, `1` if any suite fails, `2` if the environment is wrong. Logs of a
failed run are kept under `.run/`.

| Runtime | Version | Enforced |
|---|---|---|
| Node | 26.13.1 | yes, exact |
| Python | 3.13.18 | yes, exact (in `.venv`) |
| `uv` | 0.13.13 used | no, printed |
| Packages | `requirements.txt`, pinned with hashes | yes, `uv pip sync --require-hashes` |
| Platform | verified on macOS arm64 only | no |

The first run downloads packages (and, if missing, Python) through `uv`. Servers bind loopback on ephemeral
ports and each run talks only to the servers it started. Keys are new per run and removed.

## What D-056 approved (in principle)

- **`AEN-Signature`** is the HTTP authentication scheme name. It is AEN's own scheme, not RFC 9421, which does
  the signing and verification.
- The **required A2A extension** is the authoritative description of the requirements. The card also declares
  the scheme in `securitySchemes` and `securityRequirements`.
- **Two-stage failure:** `-32008` if the extension is not activated, then `401` with `WWW-Authenticate` and
  `Accept-Signature` if the signature is missing or invalid.

## `Authorization` rules

Decided by D-057, and tested here:
- the `AEN-Signature` scheme name is compared **case-insensitively** (RFC 9110 §11.1);
- duplicate `Authorization` fields are **rejected explicitly**, by counting the fields received.

**Open architectural decision:** whether the signature must cover `Authorization`. The experiment covers it as a
test condition only. Cases marked "coverage" depend on that condition.

## Placeholders, not decisions

Extension URI; extension parameter names; `AEN-Target-Agent-Id` header; `keyid` = Agent ID; signature label
and `tag`; `ecdsa-p256-sha256`; 60 s validity and 5 s skew; the covered-component list beyond D-054; the
64 KiB body limit and `413`; the order of checks after the extension. `X-Experiment-Reject` is a test
diagnostic that **must not** exist in a real profile.

## Original experiment and D-056 tests

| Suite | Design | Direction |
|---|---|---|
| `sdk_side.py client`, `neg1.py` | original: extension only, authentication first | SDK/library → Node verifier |
| `client.mjs` | original | Node signer → SDK server |
| `discovery.py` A, B, C | comparison of discovery variants | SDK → Node verifier |
| `d056_to_aen.py` | **D-056** | unmodified SDK client and library signer → Node verifier |
| `d056_to_sdk.mjs` | **D-056** | Node signer → SDK server |

`aen.mjs` is the Node side ("AEN side"), `sdk_side.py` the independent side (`a2a-sdk`,
`http-message-signatures`), `cardcheck.py` checks cards against the repository's pinned A2A schema.

Server variants: `AEN_SCHEME=1` adds the scheme and its checks, `AEN_EXT_FIRST=1` checks the extension first
(both = D-056); `sdk_side.py server KEYS d056` is the SDK equivalent. Without them, the original behaviour
applies, apart from a body limit and ephemeral ports.

## What the independent side does and does not prove

- The SDK supplies card parsing, transport, JSON-RPC and dispatch; the library supplies RFC 9421.
- **The SDK implements none of D-056 by itself.** Signing is an add-on on the client. On the server, a
  middleware written for this experiment does the extension-first ordering, the `Authorization` check, replay
  protection and both challenge headers. Those parts are our code on both sides.
- The unmodified SDK client still sends its request before learning that it cannot authenticate.
- The library reports most failures as one `InvalidSignature`, so on the SDK server several negative cases
  prove rejection but not which check caused it. The Node verifier cases assert the specific reason.

## Evidence history

`evidence/d057/` is a frozen copy of the sources that D-057 was decided on (99 `PASS`); **do not edit it**.
Its `SHA256SUMS` file has the SHA-256 recorded in D-057. `rerun-output.txt` is a later rerun of that copy, not
the original console output. Its README describes the state at that time. To run it:

    cd evidence/d057 && SCHEMA="$PWD/../../../../services/registry/src/a2a/schema/agent-card-v1.0.1.json" ./run.sh

Changes made after D-057, in the files outside that folder:
- Scheme comparison became case-insensitive on both servers. D-057 noted that the earlier code was case-sensitive.
- "Case changed after signing" is still rejected, now by the signature instead of the scheme check.
- Duplicate fields have their own rejection reason and more cases.
- **Correction:** in the earlier `d056_to_sdk.mjs`, "second Authorization field added" used `fetch`, which merges
  the two into one value. It did not send a duplicate. It now uses `node:http`. The SDK-client direction did
  send two fields.

## Not covered

Other SDKs or languages; TLS, proxies or separate hosts; durable or concurrent replay protection; restart;
real `GetTask` or `CancelTask` calls from the SDK; the order extension; signed responses; Registry key lookup,
lifecycle or trust; rate limiting; `a2a-extensions` or other headers sent twice; custom protocol bindings.
The header parsing in `aen.mjs` is too minimal to reuse.

## Specification sources

A2A tag `v1.0.1` (`docs/specification.md` §3.3.4, §4.5, §4.6, §7; `docs/topics/extensions.md`;
`specification/a2a.proto`, SHA-256 `e195bf96ab630c69797851970203e1b2b6b19528f2e9803b7d904b91a5104016`),
RFC 9421 §5, RFC 9110 §11.1 and §15.5.2.
