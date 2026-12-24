locals {
  labels = {
    project     = "aen"
    purpose     = "agent-identity-spike"
    environment = "test"
    disposable  = "true"
  }
  apis = toset([
    "serviceusage.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "compute.googleapis.com",
    "container.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "artifactregistry.googleapis.com",
  ])
}

resource "google_project_service" "api" {
  for_each           = local.apis
  service            = each.value
  disable_on_destroy = false
}

# A dedicated VPC avoids the default network's open firewall rules. No NAT, load balancer or static IP.
resource "google_compute_network" "aen" {
  name                    = "${var.cluster_name}-vpc"
  auto_create_subnetworks = false
  depends_on              = [google_project_service.api]
}

resource "google_compute_subnetwork" "aen" {
  name                     = "${var.cluster_name}-subnet"
  region                   = var.region
  network                  = google_compute_network.aen.id
  ip_cidr_range            = "10.10.0.0/24"
  private_ip_google_access = true # private nodes reach sts.googleapis.com and Artifact Registry without NAT

  secondary_ip_range {
    range_name    = "pods"
    ip_cidr_range = "10.20.0.0/17"
  }
  secondary_ip_range {
    range_name    = "services"
    ip_cidr_range = "10.30.0.0/22"
  }
}

# Nodes do not run as the Compute Engine default service account.
resource "google_service_account" "node" {
  account_id   = "aen-gke-node"
  display_name = "AEN test GKE nodes"
  depends_on   = [google_project_service.api]
}

resource "google_project_iam_member" "node" {
  project = var.project_id
  role    = "roles/container.defaultNodeServiceAccount"
  member  = google_service_account.node.member
}

resource "google_artifact_registry_repository" "aen" {
  repository_id = "aen-spike"
  location      = var.region
  format        = "DOCKER"
  labels        = local.labels
  depends_on    = [google_project_service.api]
}

resource "google_artifact_registry_repository_iam_member" "node_pull" {
  location   = google_artifact_registry_repository.aen.location
  repository = google_artifact_registry_repository.aen.name
  role       = "roles/artifactregistry.reader"
  member     = google_service_account.node.member
}

resource "google_container_cluster" "aen" {
  name                = var.cluster_name
  location            = var.region
  enable_autopilot    = true # includes Workload Identity Federation for GKE
  deletion_protection = false
  min_master_version  = var.min_gke_version
  resource_labels     = local.labels
  network             = google_compute_network.aen.id
  subnetwork          = google_compute_subnetwork.aen.id

  release_channel {
    channel = "REGULAR"
  }

  ip_allocation_policy {
    cluster_secondary_range_name  = "pods"
    services_secondary_range_name = "services"
  }

  private_cluster_config {
    enable_private_nodes = true
  }

  # kubectl uses the DNS-based endpoint, authorised by IAM (container.clusters.connect). No IP endpoint and
  # no client IP allowlist. Kubernetes ServiceAccount tokens and client certificates are not accepted on it.
  control_plane_endpoints_config {
    dns_endpoint_config {
      allow_external_traffic    = true
      enable_k8s_tokens_via_dns = false
      enable_k8s_certs_via_dns  = false
    }
    ip_endpoints_config {
      enabled = false
    }
  }

  cluster_autoscaling {
    auto_provisioning_defaults {
      service_account = google_service_account.node.email
      oauth_scopes    = ["https://www.googleapis.com/auth/cloud-platform"]
    }
  }

  depends_on = [google_project_service.api, google_project_iam_member.node]
}
