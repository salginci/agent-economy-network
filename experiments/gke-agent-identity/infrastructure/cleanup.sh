#!/bin/sh
# Removes the test resources. Run only after owner approval. Usage: cleanup.sh workload|image|infrastructure
# Required: PROJECT_ID. Optional: REGION, CLUSTER_NAME.
set -eu
cd "$(dirname "$0")"
: "${PROJECT_ID:?}"
REGION=${REGION:-europe-west3} CLUSTER_NAME=${CLUSTER_NAME:-aen-identity-lab}
case "${1:-}" in
  workload)
    CONTEXT="gke_${PROJECT_ID}_${REGION}_${CLUSTER_NAME}" # never whatever context happens to be current
    kubectl --context "$CONTEXT" delete deployment aen-identity-test -n aen-spike --ignore-not-found
    kubectl --context "$CONTEXT" delete namespace aen-spike --ignore-not-found ;;
  image)
    gcloud artifacts docker images delete "$REGION-docker.pkg.dev/$PROJECT_ID/aen-spike/identity-test" \
      --delete-tags --project "$PROJECT_ID" ;;
  infrastructure)
    # Shows the plan and asks for confirmation. Removes cluster, registry (with images), service account, VPC.
    terraform -chdir=terraform destroy -var "project_id=$PROJECT_ID" ;;
  *) echo "usage: $0 workload|image|infrastructure" >&2; exit 2 ;;
esac
