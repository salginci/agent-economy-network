#!/bin/sh
# Writes manifests into ./rendered. Local only: it calls no cloud or cluster API.
# Required: PROJECT_NUMBER, IMAGE. Optional: ORG_ID (empty if the project has no organization),
# REGION, CLUSTER_NAME, POD_CPU, POD_MEMORY.
set -eu
cd "$(dirname "$0")"
: "${PROJECT_NUMBER:?}" "${IMAGE:?}"
REGION=${REGION:-europe-west3} CLUSTER_NAME=${CLUSTER_NAME:-aen-identity-lab}
POD_CPU=${POD_CPU:-250m} POD_MEMORY=${POD_MEMORY:-512Mi} ORG_ID=${ORG_ID:-}
case "$PROJECT_NUMBER$ORG_ID" in *[!0-9]*) echo "PROJECT_NUMBER and ORG_ID must be digits" >&2; exit 2;; esac
if [ -n "$ORG_ID" ]; then
  TRUST_DOMAIN="agents.global.org-$ORG_ID.system.id.goog"; PARENT="organizations/$ORG_ID"
else
  TRUST_DOMAIN="agents.global.proj-$PROJECT_NUMBER.system.id.goog"; PARENT="projects/$PROJECT_NUMBER"
fi
ISSUER="https://sts.googleapis.com/v1/$PARENT/locations/global/workloadIdentityPools/$TRUST_DOMAIN"
SUBJECT="spiffe://$TRUST_DOMAIN/resources/container/projects/$PROJECT_NUMBER/locations/$REGION/clusters/$CLUSTER_NAME/ns/aen-spike/sa/aen-spike-agent"
rm -rf rendered && mkdir rendered
for f in namespace serviceaccount configmap deployment networkpolicy; do
  sed -e "s|__TRUST_DOMAIN__|$TRUST_DOMAIN|g" -e "s|__ISSUER__|$ISSUER|g" -e "s|__SUBJECT__|$SUBJECT|g" \
      -e "s|__IMAGE__|$IMAGE|g" -e "s|__CPU__|$POD_CPU|g" -e "s|__MEMORY__|$POD_MEMORY|g" "$f.yaml" > "rendered/$f.yaml"
done
{ echo "resources:"; for f in namespace serviceaccount configmap deployment networkpolicy; do echo "  - $f.yaml"; done; } > rendered/kustomization.yaml
! grep -rn "__[A-Z_]*__" rendered
