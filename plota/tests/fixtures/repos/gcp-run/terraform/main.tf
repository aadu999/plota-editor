provider "google" {
  project = "acme-prod"
  region  = "europe-west1"
}

resource "google_cloud_run_v2_service" "api" {
  name     = "api"
  location = "europe-west1"
  template {
    containers {
      image = "europe-docker.pkg.dev/acme/api:latest"
      env {
        name  = "DB_HOST"
        value = google_sql_database_instance.main.private_ip_address
      }
      env {
        name  = "TOPIC"
        value = google_pubsub_topic.events.name
      }
    }
  }
}

resource "google_sql_database_instance" "main" {
  name             = "main"
  database_version = "POSTGRES_15"
  region           = "europe-west1"
}

resource "google_pubsub_topic" "events" {
  name = "events"
}

resource "google_pubsub_subscription" "indexer" {
  name  = "indexer"
  topic = google_pubsub_topic.events.id
  push_config {
    push_endpoint = google_cloud_run_v2_service.indexer.uri
  }
}

resource "google_cloud_run_v2_service" "indexer" {
  name     = "indexer"
  location = "europe-west1"
  template {
    containers {
      image = "europe-docker.pkg.dev/acme/indexer:latest"
      env {
        name  = "BUCKET"
        value = google_storage_bucket.exports.name
      }
    }
  }
}

resource "google_storage_bucket" "exports" {
  name     = "acme-exports"
  location = "EU"
}
