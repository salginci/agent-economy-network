#!/bin/sh
# Saves test evidence BEFORE teardown into ./results/<UTC time>/ (git-ignored: it names the project).
# Run only after owner approval. Required: PROJECT_ID. Optional: REGION, CLUSTER_NAME.
set -eu
cd "$(dirname "$0")"
: "${PROJECT_ID:?}"
REGION=${REGION:-europe-west3} CLUSTER_NAME=${CLUSTER_NAME:-aen-identity-lab}
K="kubectl --context gke_${PROJECT_ID}_${REGION}_${CLUSTER_NAME} -n aen-spike"
OUT="results/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$OUT"
FAILED=0
save() { name=$1; shift; "$@" > "$OUT/$name" 2>&1 || { echo "FAILED: $name" >&2; FAILED=1; }; }
save probe.log $K logs deployment/aen-identity-test --timestamps
save tests-in-pod.log $K exec deployment/aen-identity-test -- node --test spike.test.mjs probe.test.mjs
save deployment.yaml $K get deployment aen-identity-test -o yaml
save events.log $K get events --sort-by=.lastTimestamp
save cluster.txt gcloud container clusters describe "$CLUSTER_NAME" --location "$REGION" --project "$PROJECT_ID" \
  --format='value(currentMasterVersion,releaseChannel.channel,autopilot.enabled,workloadIdentityConfig.workloadPool)'
# Evidence must not contain a token or key.
if grep -rqE 'eyJ[A-Za-z0-9_-]{10,}\.eyJ|-----BEGIN [A-Z ]*PRIVATE KEY' "$OUT"; then
  echo "STOP: a token or key pattern is in $OUT. Delete it and report." >&2; exit 3
fi
echo "saved to $PWD/$OUT"
exit $FAILED
