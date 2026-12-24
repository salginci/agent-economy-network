output "cluster_name" {
  value = google_container_cluster.aen.name
}

output "cluster_location" {
  value = google_container_cluster.aen.location
}

output "image_repository" {
  value = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.aen.repository_id}"
}
