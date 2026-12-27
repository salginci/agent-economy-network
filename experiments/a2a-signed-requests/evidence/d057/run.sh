#!/bin/sh
# Loopback only. Ephemeral ports, fresh keys and logs per run. Exits non-zero if any check fails.
set -eu; cd "$(dirname "$0")"
SCHEMA="${SCHEMA:-$PWD/../../services/registry/src/a2a/schema/agent-card-v1.0.1.json}"
NODE_WANT=v26.13.1 PY_WANT=3.13.18
[ "$(node --version)" = "$NODE_WANT" ] || { echo "Node $NODE_WANT required, found $(node --version)" >&2; exit 2; }
[ -f "$SCHEMA" ] || { echo "schema not found: $SCHEMA" >&2; exit 2; }
[ -x .venv/bin/python ] || uv venv -q -p "$PY_WANT" .venv
[ "$(.venv/bin/python -c 'import platform; print(platform.python_version())')" = "$PY_WANT" ] || { echo "Python $PY_WANT required in .venv; remove .venv" >&2; exit 2; }
VIRTUAL_ENV="$PWD/.venv" uv pip sync -q --require-hashes requirements.txt
PY=.venv/bin/python
export PYTHONDONTWRITEBYTECODE=1

mkdir -p .run; RUN="$(mktemp -d .run/XXXXXX)"; KEYS="$RUN/keys.json"; PIDS=''; OK=0
cleanup() {
  if [ -n "$PIDS" ]; then  # stop only the servers this run started, and do not return until they are gone
    kill $PIDS 2>/dev/null || true
    (sleep 5; kill -9 $PIDS 2>/dev/null) >/dev/null 2>&1 & watchdog=$!
    wait $PIDS 2>/dev/null || true
    { kill $watchdog; wait $watchdog; } 2>/dev/null || true
  fi
  rm -f "$KEYS"
  if [ "$OK" = 1 ]; then rm -rf "$RUN"; else echo "logs kept in $PWD/$RUN" >&2; fi
}
trap cleanup EXIT
node aen.mjs keys "$KEYS"

# start NAME command...: waits for the server this run started to report its own port in PORT
start() {
  name=$1; shift
  "$@" >"$RUN/$name.out" 2>"$RUN/$name.log" & pid=$!; PIDS="$PIDS $pid"
  i=0
  while ! grep -q '^LISTENING ' "$RUN/$name.out"; do
    kill -0 $pid 2>/dev/null && [ $i -lt 100 ] || { echo "server $name did not start" >&2; cat "$RUN/$name.log" >&2; exit 2; }
    i=$((i+1)); sleep 0.1
  done
  PORT=$(sed -n 's/^LISTENING //p' "$RUN/$name.out")
}
start aen-original node aen.mjs serve 0 "$KEYS"; A=$PORT
start sdk-original $PY sdk_side.py server "$KEYS"; S=$PORT
start aen-ext-auth-first node aen.mjs serve 0 "$KEYS"; V1=$PORT
start aen-ext-first env AEN_EXT_FIRST=1 node aen.mjs serve 0 "$KEYS"; V2=$PORT
start aen-d056 env AEN_SCHEME=1 AEN_EXT_FIRST=1 node aen.mjs serve 0 "$KEYS"; D=$PORT
start sdk-d056 $PY sdk_side.py server "$KEYS" d056; DS=$PORT

FAILED=''
run() { title=$1; shift; echo "== $title"; "$@" || FAILED="$FAILED [$title]"; }
echo "node $(node --version), python $PY_WANT, $(uv --version)"
for m in signed no-activation vanilla; do run "original: SDK client -> AEN ($m)" $PY sdk_side.py client "$A" "$KEYS" $m; done
run "original: library signer negatives -> AEN" $PY neg1.py "$A" "$KEYS"
run "original: AEN signer -> SDK server" node client.mjs "$S" "$KEYS"
run "discovery A: extension only, authentication first" $PY discovery.py "$V1" ext-auth-first "$KEYS"
run "discovery B: extension only, extension first" $PY discovery.py "$V2" ext "$KEYS"
run "discovery C: extension + scheme, extension first" env AEN_SCHEME=1 $PY discovery.py "$D" scheme "$KEYS"
for v in 0 1; do run "card schema (AEN_SCHEME=$v)" env AEN_SCHEME=$v $PY cardcheck.py "$SCHEMA"; done
start aen-d056-fresh env AEN_SCHEME=1 AEN_EXT_FIRST=1 node aen.mjs serve 0 "$KEYS"; D=$PORT
run "D-056: SDK client and library -> AEN verifier" $PY d056_to_aen.py "$D" "$KEYS" "$SCHEMA"
run "D-056: AEN client -> SDK server" node d056_to_sdk.mjs "$DS" "$KEYS"

if [ -n "$FAILED" ]; then echo "FAILED:$FAILED" >&2; exit 1; fi
OK=1; echo "ALL SUITES PASSED"
