# GKE Autopilot test environment for Agent Identity

**Prepared, not applied.** No project, API, billing link, cluster or image exists because of these files.
Every command below needs the owner's approval. Run from `experiments/gke-agent-identity/`.

## Contents

| Path | What it is |
|---|---|
| `terraform/` | APIs, VPC and subnet, node service account, Artifact Registry repository, Autopilot cluster |
| `kubernetes/` | Namespace, ServiceAccount, ConfigMap, Deployment, NetworkPolicy; `render.sh` fills them in |
| `image/Dockerfile` | Node 26.13.1 (pinned by digest), locked dependencies, spike code |
| `../cleanup.sh` | Removal |
| [`CHECKLIST.md`](CHECKLIST.md) | Before deploying: owner inputs, cost, risks |

## Resources Terraform would create

| Resource | Name | Billable |
|---|---|---|
| Enabled APIs (7), see below | | No |
| VPC and subnet (`10.10.0.0/24`, pods `10.20.0.0/17`, services `10.30.0.0/22`, Private Google Access) | `aen-identity-lab-vpc`, `-subnet` | No charge found |
| Service account and `roles/container.defaultNodeServiceAccount` | `aen-gke-node` | No |
| Artifact Registry Docker repository and reader binding | `aen-spike` | Storage above 0.5 GiB-month |
| GKE Autopilot cluster, Regular channel, private nodes, DNS-based control-plane endpoint only | `aen-identity-lab` | Management fee |

Kubernetes (not Terraform): the Deployment's one Pod is billed while it runs. There is no Cloud NAT, load
balancer, static IP, Cloud SQL or Cloud Build.

### Why each API and resource is there

| API | Needed for |
|---|---|
| `serviceusage` | Terraform enabling the other APIs |
| `cloudresourcemanager` | Terraform granting the node role on the project |
| `compute` | VPC and subnet |
| `container` | The cluster |
| `iam` | The node service account |
| `iamcredentials` | Listed as required by the Workload Identity Federation for GKE guide |
| `artifactregistry` | The image repository |

`sts.googleapis.com` was removed: no Google page read for this asks to enable it for GKE, and the issuer's
discovery and key URLs are public. If token issuance fails, check this first. Enabling `container` may turn on
further dependency APIs automatically; this can only be seen in a real project.

The VPC could be replaced by the `default` network, but that carries broad preset firewall rules. The node
service account could be replaced by the Compute Engine default account, which can hold far wider rights. Both
are kept for least privilege. The repository and its reader binding are needed because private nodes cannot
pull from Docker Hub.

## Connectivity assumptions

| From | To | Path | Status |
|---|---|---|---|
| Pod | GKE metadata server (token) | On the node; no network egress | Documented; probe check `metadataTokenIssued` |
| Pod | `sts.googleapis.com` (discovery, JWKS) | Private Google Access from the Pod's alias IP range | Documented; probe check `jwksReachable` |
| Node | Artifact Registry `*.pkg.dev` (image pull) | Private Google Access | Documented; the Pod starts only if it works |
| Owner's machine | Control-plane DNS endpoint `*.gke.goog` | Public Google API front end, IAM | Documented |

**None of this has been observed; it is read from documentation.** It relies on: Private Google Access on the
subnet; the VPC's default route `0.0.0.0/0` to `default-internet-gateway` still existing; the implied
allow-egress firewall rule with nothing overriding it; default public DNS for Google APIs; no organization
policy or VPC Service Controls blocking these; and the NetworkPolicy restricting only ingress.

There is **no Cloud NAT**, so the Pod cannot reach non-Google destinations. The receiver in this test runs inside
the same Pod. Reaching an external Market Agent is a later phase that adds NAT.

## Build

The image is built on the owner's machine with Docker (the Autopilot nodes are amd64), so Cloud Build is not
needed. The nodes are private and cannot pull from Docker Hub, hence Artifact Registry.

## Lifecycle: create, prove, destroy

The cluster exists only to show that Google issues a real Agent Identity token to the Node.js code. Target:
**2 to 4 hours, and destroyed at 4 hours whether the test passed or not.** Times are assumptions, not published
guarantees.

| Phase | Step | Assumed time | Billing |
|---|---|---|---|
| 0 | Local, before any cloud step: tools installed, Docker running, image built, tests pass | any | none |
| 1 | Enable APIs, create the image repository, push | 10 min | image storage |
| 2 | `terraform apply`: network, service account, Autopilot cluster | 10–20 min | management fee from cluster creation |
| 3 | Deploy the Pod; first Autopilot scheduling | 5–10 min | Pod from scheduling |
| 4 | Live probe: token, verification, AEN-Signature checks (run at Pod start) | 5 min | |
| 5 | `collect.sh`: save logs and results; review them | 10–30 min | |
| 6 | `terraform destroy`, then verify nothing remains | 10–20 min | stops |

A real token **refresh** is not part of the proof. Seeing one needs about an hour of Pod time (the documented
example token lasts one hour). It stays untested unless the owner chooses to wait.

## Deploy (after approval)

    export PROJECT_ID=aen-agent-identity-lab REGION=europe-west3 CLUSTER_NAME=aen-identity-lab
    # The project must already exist with billing linked (owner's action).
    gcloud auth login && gcloud auth application-default login      # your own terminal
    gcloud services enable serviceusage.googleapis.com cloudresourcemanager.googleapis.com --project $PROJECT_ID
    gcloud container get-server-config --region $REGION --project $PROJECT_ID   # confirm >= 1.37.2-gke.1803000
    gcloud projects get-ancestors $PROJECT_ID     # note the organization ID, if any
    gcloud projects describe $PROJECT_ID --format='value(projectNumber)'

    gcloud components install gke-gcloud-auth-plugin                              # if missing; kubectl needs it
    docker build --platform linux/amd64 -f infrastructure/image/Dockerfile -t aen-identity-test:v1 .   # phase 0
    cp infrastructure/terraform/terraform.tfvars.example infrastructure/terraform/terraform.tfvars  # edit it
    terraform -chdir=infrastructure/terraform init
    # Phase 1: only the APIs and the repository, so the image is ready before the cluster costs anything.
    terraform -chdir=infrastructure/terraform apply -target=google_artifact_registry_repository.aen
    REPO=$REGION-docker.pkg.dev/$PROJECT_ID/aen-spike
    gcloud auth configure-docker $REGION-docker.pkg.dev
    docker tag aen-identity-test:v1 $REPO/identity-test:v1
    docker push $REPO/identity-test:v1
    export IMAGE=$(docker inspect --format='{{index .RepoDigests 0}}' $REPO/identity-test:v1)
    # Phase 2: everything else. The four-hour clock starts here.
    terraform -chdir=infrastructure/terraform plan -out=aen.tfplan                # review before the next line
    terraform -chdir=infrastructure/terraform apply aen.tfplan

    PROJECT_NUMBER=<number> ORG_ID=<organization id or empty> IMAGE=$IMAGE ./infrastructure/kubernetes/render.sh
    gcloud container clusters get-credentials $CLUSTER_NAME --location $REGION --project $PROJECT_ID --dns-endpoint
    kubectl apply -f infrastructure/kubernetes/rendered/namespace.yaml
    kubectl apply -k infrastructure/kubernetes/rendered
    kubectl -n aen-spike rollout status deployment/aen-identity-test --timeout=10m

`rollout status` succeeds only if every live check passed (readiness is the probe result).

Control-plane access uses your Google identity: it needs the IAM permission `container.clusters.connect`
(in `roles/container.developer`, or project Owner). No IP address is allowlisted. The endpoint is reachable
from the internet, so IAM is what protects it.

## Save the results (phase 5)

    ./infrastructure/collect.sh       # PROJECT_ID set; writes infrastructure/results/<time>/

It saves the probe log (claim names, identifiers, check results, never a token), the in-Pod test run, the
Deployment, events and the cluster version, and stops if a token or key pattern is found. The proof is passed
when the Deployment is ready and `probe.log` shows `passed: true`.

Control-plane access uses your Google identity (`container.clusters.connect`, in `roles/container.developer`
or project Owner). No IP address is allowlisted; the endpoint is internet-reachable and IAM protects it.

## Destroy (phase 6)

    ./infrastructure/cleanup.sh infrastructure     # cluster, repository and image, service account, VPC

This one command is enough: the namespace and Pod go with the cluster. Then confirm each list is empty of
`aen` entries:

    gcloud container clusters list --project $PROJECT_ID
    gcloud compute instances list --project $PROJECT_ID
    gcloud compute disks list --project $PROJECT_ID
    gcloud compute networks list --project $PROJECT_ID
    gcloud compute firewall-rules list --project $PROJECT_ID
    gcloud artifacts repositories list --project $PROJECT_ID
    gcloud iam service-accounts list --project $PROJECT_ID
    terraform -chdir=infrastructure/terraform state list        # prints nothing

Enabled APIs stay enabled and cost nothing by themselves. Cloud Logging may keep the Pod's logs after the
cluster is gone. If the project is dedicated to this test, deleting it is the most complete cleanup.
