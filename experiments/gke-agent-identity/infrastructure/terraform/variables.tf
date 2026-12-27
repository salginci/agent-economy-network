variable "project_id" {
  type        = string
  description = "Existing sandbox project. Terraform does not create it or attach billing."
}

variable "region" {
  type    = string
  default = "europe-west3"
}

variable "cluster_name" {
  type    = string
  default = "aen-identity-lab"
}

variable "namespace" {
  type        = string
  default     = "aen-spike"
  description = "Kubernetes namespace. Informational here; render.sh creates the manifests."
}

variable "min_gke_version" {
  type        = string
  default     = "1.37.2-gke.1803000"
  description = "Agent Identity GA minimum for the Regular channel."
}

variable "billing_assumption" {
  type        = string
  default     = "Billing is linked by the owner outside Terraform. No budget or billing resource is managed here."
  description = "Documentation only."
}

# Autopilot has no node sizing. These size the test pod; render.sh takes the same values.
variable "pod_cpu" {
  type    = string
  default = "250m"
}

variable "pod_memory" {
  type    = string
  default = "512Mi"
}
