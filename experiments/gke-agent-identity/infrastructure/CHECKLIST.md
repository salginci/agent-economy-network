# Pre-deployment checklist, cost and risks

## Needed from the owner

- [ ] Approval to create the resources in [README.md](README.md) and to spend on them.
- [ ] The project: create `aen-agent-identity-lab` or name another. **Availability of that ID was not checked**
      (it needs an authenticated query); its format is valid.
- [ ] Billing account linked to it, and whether the $74.40 GKE credit is already used by another cluster.
- [ ] Organization ID, or confirmation that the project has none.
- [ ] Permissions: project Owner, or equivalent for APIs, IAM, network, GKE and Artifact Registry.
- [ ] Budget amount and who receives alerts (optional for a run this short).

## Before apply

- [ ] `terraform plan` reviewed: only the listed resources.
- [ ] GKE version available in the Regular channel in `europe-west3`.
- [ ] Docker is running locally (it was not while preparing; **the image has never been built**).
- [ ] `npm test` passes (40 tests).
- [ ] `gke-gcloud-auth-plugin` is installed.
- [ ] Someone is assigned to run the teardown within four hours.

## Cost estimate: one 2 to 4 hour run (Frankfurt)

USD list prices, default column, read 2026-12-22 with the region set to Frankfurt on the official GKE, VM
instance and disk pricing pages. The whole window is billed here as if the Pod or node ran throughout.

| Component | Autopilot (2 h / 4 h) | Zonal Standard, 1 × `e2-medium` (2 h / 4 h) |
|---|---|---|
| Management fee, $0.10/h | $0.20 / $0.40 | $0.20 / $0.40 |
| Free Tier credit, if unused | −$0.20 / −$0.40 | −$0.20 / −$0.40 |
| Compute | Pod 0.25 vCPU, 0.5 GiB, 1 GiB disk at $0.017675/h: $0.04 / $0.07 | VM $0.043168/h: $0.09 / $0.17 |
| Node boot disk | included | 30 GiB balanced at $0.000164384/GiB-h: $0.01 / $0.02 |
| Artifact Registry | about $0 (0.5 GiB-month free) | same |
| NAT, load balancer, static IP | none | none |
| Private Google Access, internal traffic | no charge found | same |
| **Total, credit available** | **$0.04 / $0.07** | **$0.10 / $0.19** |
| **Total, credit used elsewhere** | **$0.24 / $0.47** | **$0.30 / $0.59** |

Logging and monitoring rates were not checked; the volume is tiny. A Standard cluster left at GKE's default
100 GB disk would cost more than shown.

**Choice: Autopilot.** It is cheaper for one small Pod, has no node pool to configure, has Workload Identity
Federation on by default, and its Terraform is already written. Standard would need node pool, workload metadata
and disk settings added. Both qualify for the credit.

**The real cost risk is forgetting the teardown:** left running, Autopilot is about $13 a month with the credit
and $86 without.

## Budget proposal

$30 per month on the sandbox project, alerts at 50%, 90% and 100% of actual and 100% of forecast:

    gcloud billing budgets create --billing-account=<ACCOUNT_ID> --display-name=aen-lab \
      --budget-amount=30USD --filter-projects=projects/<PROJECT_NUMBER> \
      --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0 \
      --threshold-rule=percent=1.0,basis=forecasted-spend

**A budget alert does not cap or stop spending**, and billing data can lag, so it will not protect a four-hour
run. Deleting the resources does. The command needs the Cloud
Billing Budget API and billing-account permission; it was not run.

## Unresolved technical risks

| Risk | Effect if it happens |
|---|---|
| The metadata server returns something other than an agent identity token to the Node library | The main thing under test; readiness fails |
| Real subject, issuer or claims differ from the documentation (for example extra claims) | A check fails; read the logs before changing expectations |
| `automountServiceAccountToken: false` or the restricted Pod settings interfere with identity | Not tested; relax one setting at a time |
| Unbound token is a bearer token | Mitigated only by also requiring `AEN-Signature` |
| Full-format token carries project, cluster, namespace and Pod names | It would reach an external seller; the probe reports whether standard format is obtainable |
| Control-plane DNS endpoint is internet-reachable | Protected by IAM only; a stolen Google credential with `container.clusters.connect` reaches it |
| Private nodes and no Cloud NAT: Pods reach Google APIs only | Enough for this test. The live demo, which calls a non-Google Market Agent, needs NAT (extra cost) or another design |
| Autopilot may adjust resource requests | Changes cost slightly |
| Terraform was validated but never planned against a real project | Apply errors are possible, such as IAM propagation or version availability |
| Replay store is in memory | Acceptable for one replica; not a production design |
