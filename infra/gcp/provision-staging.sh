#!/usr/bin/env bash
set -euo pipefail

# Idempotent least-privilege GCP Cloud Run staging provisioning script (Phase 5.5).
# Supports --dry-run to print exact commands safely without requiring cloud credentials or billing.
# Refuses production project IDs cleanly.

PROJECT_ID="${STAGING_GCP_PROJECT_ID:-}"
REGION="${STAGING_GCP_REGION:-asia-south1}"
GITHUB_REPO="${GITHUB_REPOSITORY:-phaniranjan/exam-portal}"
ARTIFACT_REPO="${STAGING_ARTIFACT_REPO:-exam-portal-staging}"
DRY_RUN=false

while [ "$#" -gt 0 ]; do
  case "$1" in
    --project-id)
      PROJECT_ID="$2"
      shift 2
      ;;
    --region)
      REGION="$2"
      shift 2
      ;;
    --github-repo)
      GITHUB_REPO="$2"
      shift 2
      ;;
    --artifact-repo)
      ARTIFACT_REPO="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=true
      shift 1
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$PROJECT_ID" ]; then
  echo "Missing --project-id (or STAGING_GCP_PROJECT_ID)." >&2
  exit 1
fi

case "${PROJECT_ID,,}" in
  *prod*|*production*)
    echo "Refusing staging GCP provisioning against protected production project ID: $PROJECT_ID" >&2
    exit 1
    ;;
esac

run_cmd() {
  if [ "$DRY_RUN" = true ]; then
    printf '[DRY-RUN] %s\n' "$*"
  else
    eval "$@"
  fi
}

DEPLOYER_SA="exam-portal-staging-deployer"
RUNTIME_SA="exam-portal-staging-runtime"
DEPLOYER_EMAIL="${DEPLOYER_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
RUNTIME_EMAIL="${RUNTIME_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
WIF_POOL="github-staging-pool"
WIF_PROVIDER="github-staging-oidc"

echo "=== Provisioning GCP staging prerequisites (project=${PROJECT_ID}, region=${REGION}, repo=${GITHUB_REPO}, dry_run=${DRY_RUN}) ==="

run_cmd "gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com iam.googleapis.com iamcredentials.googleapis.com monitoring.googleapis.com logging.googleapis.com --project=\"${PROJECT_ID}\""

run_cmd "gcloud artifacts repositories create \"${ARTIFACT_REPO}\" --repository-format=docker --location=\"${REGION}\" --description=\"Exam Portal Staging OCI Images\" --project=\"${PROJECT_ID}\" || true"

run_cmd "gcloud iam service-accounts create \"${DEPLOYER_SA}\" --display-name=\"Exam Portal Staging GitHub Deployer\" --project=\"${PROJECT_ID}\" || true"
run_cmd "gcloud iam service-accounts create \"${RUNTIME_SA}\" --display-name=\"Exam Portal Staging Runtime\" --project=\"${PROJECT_ID}\" || true"

# Least-privilege deployer bindings
run_cmd "gcloud projects add-iam-policy-binding \"${PROJECT_ID}\" --member=\"serviceAccount:${DEPLOYER_EMAIL}\" --role=\"roles/run.developer\""
run_cmd "gcloud projects add-iam-policy-binding \"${PROJECT_ID}\" --member=\"serviceAccount:${DEPLOYER_EMAIL}\" --role=\"roles/artifactregistry.writer\""
run_cmd "gcloud iam service-accounts add-iam-policy-binding \"${RUNTIME_EMAIL}\" --member=\"serviceAccount:${DEPLOYER_EMAIL}\" --role=\"roles/iam.serviceAccountUser\" --project=\"${PROJECT_ID}\""

# Least-privilege Workload Identity Federation scoped strictly to repository + staging environment
run_cmd "gcloud iam workload-identity-pools create \"${WIF_POOL}\" --location=\"global\" --display-name=\"GitHub Staging WIF Pool\" --project=\"${PROJECT_ID}\" || true"
run_cmd "gcloud iam workload-identity-pools providers create-oidc \"${WIF_PROVIDER}\" --location=\"global\" --workload-identity-pool=\"${WIF_POOL}\" --issuer-uri=\"https://token.actions.githubusercontent.com\" --attribute-mapping=\"google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.environment=assertion.environment\" --attribute-condition=\"assertion.repository=='${GITHUB_REPO}' && assertion.environment=='staging'\" --project=\"${PROJECT_ID}\" || true"

# Secret Manager secret containers + runtime accessor grants (secret payload versions must be added securely via Secret Manager, never via git/CLI scripts)
for secret_name in staging-supabase-service-role-key staging-student-session-secret staging-observability-bearer-token staging-ingestion-database-url staging-gemini-api-key; do
  run_cmd "gcloud secrets create \"${secret_name}\" --replication-policy=\"user-managed\" --locations=\"${REGION}\" --project=\"${PROJECT_ID}\" || true"
  run_cmd "gcloud secrets add-iam-policy-binding \"${secret_name}\" --member=\"serviceAccount:${RUNTIME_EMAIL}\" --role=\"roles/secretmanager.secretAccessor\" --project=\"${PROJECT_ID}\""
done

echo "Provisioning steps complete (populate secret versions and pin STAGING_SECRET_VER_* before running deploy-staging.yml)."
