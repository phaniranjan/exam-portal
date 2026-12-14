#!/usr/bin/env bash
set -euo pipefail

# Idempotent least-privilege GCP Cloud Run staging provisioning script (Phase 5.5).
# - Zero eval: executes gcloud directly with quoted argument arrays.
# - Fail-closed: distinguishes NOT_FOUND from PERMISSION_DENIED / configuration drift.
# - WIF scoped via attribute.repo_env == <github_repo>:staging and numeric project number.
# - Distinct least-privilege identities for deployer, web runtime, and ingestion worker runtime.

PROJECT_ID="${STAGING_GCP_PROJECT_ID:-}"
PROJECT_NUMBER="${STAGING_GCP_PROJECT_NUMBER:-}"
REGION="${STAGING_GCP_REGION:-asia-south1}"
GITHUB_REPO="${GITHUB_REPOSITORY:-phaniranjan/exam-portal}"
ARTIFACT_REPO="${STAGING_ARTIFACT_REPO:-exam-portal-staging}"
DRY_RUN=false

while [ "$#" -gt 0 ]; do
  case "$1" in
    --project-id)
      [ "$#" -ge 2 ] || { echo "Missing value for --project-id" >&2; exit 2; }
      PROJECT_ID="$2"
      shift 2
      ;;
    --project-number)
      [ "$#" -ge 2 ] || { echo "Missing value for --project-number" >&2; exit 2; }
      PROJECT_NUMBER="$2"
      shift 2
      ;;
    --region)
      [ "$#" -ge 2 ] || { echo "Missing value for --region" >&2; exit 2; }
      REGION="$2"
      shift 2
      ;;
    --github-repo)
      [ "$#" -ge 2 ] || { echo "Missing value for --github-repo" >&2; exit 2; }
      GITHUB_REPO="$2"
      shift 2
      ;;
    --artifact-repo)
      [ "$#" -ge 2 ] || { echo "Missing value for --artifact-repo" >&2; exit 2; }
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
  *prod*|*production*|*live*)
    echo "Refusing staging GCP provisioning against protected production project ID: ${PROJECT_ID}" >&2
    exit 1
    ;;
esac

if [[ ! "$PROJECT_ID" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]; then
  echo "Invalid GCP project ID format: ${PROJECT_ID}" >&2
  exit 1
fi

case "$REGION" in
  asia-south1|asia-south2)
    ;;
  *)
    echo "Refusing unapproved GCP region '${REGION}'. Approved staging regions: asia-south1, asia-south2." >&2
    exit 1
    ;;
esac

if [[ ! "$ARTIFACT_REPO" =~ ^[a-z][a-z0-9-]{1,61}[a-z0-9]$ ]] || [[ "${ARTIFACT_REPO,,}" == *prod* ]]; then
  echo "Invalid or unsafe Artifact Registry repository name: ${ARTIFACT_REPO}" >&2
  exit 1
fi

if [[ ! "$GITHUB_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "Invalid GitHub repository slug (expected owner/repo): ${GITHUB_REPO}" >&2
  exit 1
fi

if [ -n "$PROJECT_NUMBER" ] && [[ ! "$PROJECT_NUMBER" =~ ^[1-9][0-9]*$ ]]; then
  echo "Invalid numeric GCP project number: ${PROJECT_NUMBER}" >&2
  exit 1
fi

gcloud_exec() {
  if [ "$DRY_RUN" = true ]; then
    printf '[DRY-RUN] %q' "$1"
    shift
    for arg in "$@"; do
      printf ' %q' "$arg"
    done
    printf '\n'
    return 0
  fi
  "$@"
}

is_not_found_error() {
  local err_msg="${1:-}"
  case "${err_msg,,}" in
    *not_found*|*"not found"*|*"does not exist"*|*"was not found"*|*404*)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

ensure_artifact_repo() {
  if [ "$DRY_RUN" = true ]; then
    gcloud_exec gcloud artifacts repositories create "${ARTIFACT_REPO}" \
      --repository-format=docker \
      --location="${REGION}" \
      --description="Exam Portal Staging OCI Images" \
      --project="${PROJECT_ID}"
    return 0
  fi

  local out=""
  local err_file
  err_file="$(mktemp)"
  if out="$(gcloud artifacts repositories describe "${ARTIFACT_REPO}" \
      --location="${REGION}" \
      --project="${PROJECT_ID}" \
      --format="value(format)" 2>"$err_file")"; then
    rm -f "$err_file"
    if [ "${out^^}" != "DOCKER" ]; then
      echo "Artifact Registry repository '${ARTIFACT_REPO}' has unexpected format '${out}' (expected DOCKER)." >&2
      return 1
    fi
    echo "[VERIFIED] Artifact Registry repository verified: ${ARTIFACT_REPO} (${REGION}, DOCKER)"
    return 0
  fi

  local err_msg
  err_msg="$(cat "$err_file")"
  rm -f "$err_file"
  if is_not_found_error "$err_msg"; then
    gcloud artifacts repositories create "${ARTIFACT_REPO}" \
      --repository-format=docker \
      --location="${REGION}" \
      --description="Exam Portal Staging OCI Images" \
      --project="${PROJECT_ID}"
    echo "[CREATED] Artifact Registry repository created: ${ARTIFACT_REPO} (${REGION})"
    return 0
  fi

  echo "Failed to inspect Artifact Registry repository '${ARTIFACT_REPO}': ${err_msg}" >&2
  return 1
}

ensure_service_account() {
  local sa_name="$1"
  local display_name="$2"
  local sa_email="${sa_name}@${PROJECT_ID}.iam.gserviceaccount.com"

  if [ "$DRY_RUN" = true ]; then
    gcloud_exec gcloud iam service-accounts create "${sa_name}" \
      --display-name="${display_name}" \
      --project="${PROJECT_ID}"
    return 0
  fi

  local err_file
  err_file="$(mktemp)"
  if gcloud iam service-accounts describe "${sa_email}" \
      --project="${PROJECT_ID}" \
      --format="value(email)" >/dev/null 2>"$err_file"; then
    rm -f "$err_file"
    echo "[VERIFIED] Service account verified: ${sa_email}"
    return 0
  fi

  local err_msg
  err_msg="$(cat "$err_file")"
  rm -f "$err_file"
  if is_not_found_error "$err_msg"; then
    gcloud iam service-accounts create "${sa_name}" \
      --display-name="${display_name}" \
      --project="${PROJECT_ID}"
    echo "[CREATED] Service account created: ${sa_email}"
    return 0
  fi

  echo "Failed to inspect service account '${sa_email}': ${err_msg}" >&2
  return 1
}

ensure_wif_pool() {
  local pool_id="$1"
  if [ "$DRY_RUN" = true ]; then
    gcloud_exec gcloud iam workload-identity-pools create "${pool_id}" \
      --location="global" \
      --display-name="GitHub Staging WIF Pool" \
      --project="${PROJECT_ID}"
    return 0
  fi

  local state=""
  local err_file
  err_file="$(mktemp)"
  if state="$(gcloud iam workload-identity-pools describe "${pool_id}" \
      --location="global" \
      --project="${PROJECT_ID}" \
      --format="value(state)" 2>"$err_file")"; then
    rm -f "$err_file"
    if [ "${state}" != "ACTIVE" ]; then
      echo "Workload Identity Pool '${pool_id}' is not ACTIVE (state=${state})." >&2
      return 1
    fi
    echo "[VERIFIED] Workload Identity Pool verified: ${pool_id} (ACTIVE)"
    return 0
  fi

  local err_msg
  err_msg="$(cat "$err_file")"
  rm -f "$err_file"
  if is_not_found_error "$err_msg"; then
    gcloud iam workload-identity-pools create "${pool_id}" \
      --location="global" \
      --display-name="GitHub Staging WIF Pool" \
      --project="${PROJECT_ID}"
    echo "[CREATED] Workload Identity Pool created: ${pool_id}"
    return 0
  fi

  echo "Failed to inspect Workload Identity Pool '${pool_id}': ${err_msg}" >&2
  return 1
}

ensure_wif_provider() {
  local pool_id="$1"
  local provider_id="$2"
  local expected_condition="assertion.repository=='${GITHUB_REPO}' && assertion.environment=='staging'"
  local attr_mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.environment=assertion.environment,attribute.repo_env=assertion.repository+':'+assertion.environment"

  if [ "$DRY_RUN" = true ]; then
    gcloud_exec gcloud iam workload-identity-pools providers create-oidc "${provider_id}" \
      --location="global" \
      --workload-identity-pool="${pool_id}" \
      --issuer-uri="https://token.actions.githubusercontent.com" \
      --attribute-mapping="${attr_mapping}" \
      --attribute-condition="${expected_condition}" \
      --project="${PROJECT_ID}"
    return 0
  fi

  local existing_condition=""
  local err_file
  err_file="$(mktemp)"
  if existing_condition="$(gcloud iam workload-identity-pools providers describe "${provider_id}" \
      --location="global" \
      --workload-identity-pool="${pool_id}" \
      --project="${PROJECT_ID}" \
      --format="value(attributeCondition)" 2>"$err_file")"; then
    rm -f "$err_file"
    if [[ "$existing_condition" != *"assertion.repository=='${GITHUB_REPO}'"* ]] || [[ "$existing_condition" != *"assertion.environment=='staging'"* ]]; then
      echo "Existing OIDC WIF provider '${provider_id}' has invalid/broad attributeCondition: ${existing_condition}" >&2
      return 1
    fi
    echo "[VERIFIED] OIDC WIF provider verified: ${provider_id}"
    return 0
  fi

  local err_msg
  err_msg="$(cat "$err_file")"
  rm -f "$err_file"
  if is_not_found_error "$err_msg"; then
    gcloud iam workload-identity-pools providers create-oidc "${provider_id}" \
      --location="global" \
      --workload-identity-pool="${pool_id}" \
      --issuer-uri="https://token.actions.githubusercontent.com" \
      --attribute-mapping="${attr_mapping}" \
      --attribute-condition="${expected_condition}" \
      --project="${PROJECT_ID}"
    echo "[CREATED] OIDC WIF provider created: ${provider_id}"
    return 0
  fi

  echo "Failed to inspect OIDC WIF provider '${provider_id}': ${err_msg}" >&2
  return 1
}

ensure_secret_and_accessor() {
  local secret_name="$1"
  local accessor_email="$2"

  if [ "$DRY_RUN" = true ]; then
    gcloud_exec gcloud secrets create "${secret_name}" \
      --replication-policy="user-managed" \
      --locations="${REGION}" \
      --project="${PROJECT_ID}"
    gcloud_exec gcloud secrets add-iam-policy-binding "${secret_name}" \
      --member="serviceAccount:${accessor_email}" \
      --role="roles/secretmanager.secretAccessor" \
      --project="${PROJECT_ID}"
    return 0
  fi

  local err_file
  err_file="$(mktemp)"
  if gcloud secrets describe "${secret_name}" \
      --project="${PROJECT_ID}" \
      --format="value(name)" >/dev/null 2>"$err_file"; then
    rm -f "$err_file"
    echo "[VERIFIED] Secret container verified: ${secret_name}"
  else
    local err_msg
    err_msg="$(cat "$err_file")"
    rm -f "$err_file"
    if is_not_found_error "$err_msg"; then
      gcloud secrets create "${secret_name}" \
        --replication-policy="user-managed" \
        --locations="${REGION}" \
        --project="${PROJECT_ID}"
      echo "[CREATED] Secret container created: ${secret_name}"
    else
      echo "Failed to inspect Secret Manager secret '${secret_name}': ${err_msg}" >&2
      return 1
    fi
  fi

  gcloud secrets add-iam-policy-binding "${secret_name}" \
    --member="serviceAccount:${accessor_email}" \
    --role="roles/secretmanager.secretAccessor" \
    --project="${PROJECT_ID}" >/dev/null
}

DEPLOYER_SA="exam-portal-staging-deployer"
WEB_RUNTIME_SA="exam-portal-staging-web-rt"
WORKER_RUNTIME_SA="exam-portal-staging-worker-rt"
DEPLOYER_EMAIL="${DEPLOYER_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
WEB_RUNTIME_EMAIL="${WEB_RUNTIME_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
WORKER_RUNTIME_EMAIL="${WORKER_RUNTIME_SA}@${PROJECT_ID}.iam.gserviceaccount.com"
WIF_POOL="github-staging-pool"
WIF_PROVIDER="github-staging-oidc"

echo "=== Provisioning GCP staging prerequisites (project=${PROJECT_ID}, region=${REGION}, repo=${GITHUB_REPO}, dry_run=${DRY_RUN}) ==="

gcloud_exec gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  monitoring.googleapis.com \
  logging.googleapis.com \
  --project="${PROJECT_ID}"

ensure_artifact_repo
ensure_service_account "${DEPLOYER_SA}" "Exam Portal Staging GitHub Deployer"
ensure_service_account "${WEB_RUNTIME_SA}" "Exam Portal Staging Web Runtime"
ensure_service_account "${WORKER_RUNTIME_SA}" "Exam Portal Staging Worker Runtime"

# Least-privilege deployer bindings:
# 1. Repository-scoped Artifact Registry writer (never project-wide).
gcloud_exec gcloud artifacts repositories add-iam-policy-binding "${ARTIFACT_REPO}" \
  --location="${REGION}" \
  --project="${PROJECT_ID}" \
  --member="serviceAccount:${DEPLOYER_EMAIL}" \
  --role="roles/artifactregistry.writer"

# 2. roles/run.developer on staging project allows initial Cloud Run service creation and revision updates
#    in this dedicated staging project while run.serviceAgent / IAM prevents granting secret access to deployer.
gcloud_exec gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${DEPLOYER_EMAIL}" \
  --role="roles/run.developer"

# 3. Runtime impersonation restricted strictly to the web and worker runtime SAs.
gcloud_exec gcloud iam service-accounts add-iam-policy-binding "${WEB_RUNTIME_EMAIL}" \
  --member="serviceAccount:${DEPLOYER_EMAIL}" \
  --role="roles/iam.serviceAccountUser" \
  --project="${PROJECT_ID}"

gcloud_exec gcloud iam service-accounts add-iam-policy-binding "${WORKER_RUNTIME_EMAIL}" \
  --member="serviceAccount:${DEPLOYER_EMAIL}" \
  --role="roles/iam.serviceAccountUser" \
  --project="${PROJECT_ID}"

# 4. Authenticated invocation on IAM-restricted worker service if already deployed (CI OIDC probing).
if [ "$DRY_RUN" = true ]; then
  echo "[DRY-RUN] (when exam-portal-ingestion-staging exists) gcloud run services add-iam-policy-binding exam-portal-ingestion-staging --region=${REGION} --project=${PROJECT_ID} --member=serviceAccount:${DEPLOYER_EMAIL} --role=roles/run.invoker"
elif gcloud run services describe "exam-portal-ingestion-staging" --region="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud_exec gcloud run services add-iam-policy-binding "exam-portal-ingestion-staging" \
    --region="${REGION}" \
    --project="${PROJECT_ID}" \
    --member="serviceAccount:${DEPLOYER_EMAIL}" \
    --role="roles/run.invoker" >/dev/null
  echo "[VERIFIED] Worker invoker binding applied for deployer on exam-portal-ingestion-staging"
fi

# Workload Identity Federation scoped strictly to repo_env == <GITHUB_REPO>:staging
ensure_wif_pool "${WIF_POOL}"
ensure_wif_provider "${WIF_POOL}" "${WIF_PROVIDER}"

if [ -z "$PROJECT_NUMBER" ]; then
  if [ "$DRY_RUN" = true ]; then
    PROJECT_NUMBER="<PROJECT_NUMBER>"
  else
    PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format="value(projectNumber)" | tr -d '[:space:]')"
    if [[ ! "$PROJECT_NUMBER" =~ ^[1-9][0-9]*$ ]]; then
      echo "Failed to resolve valid numeric project number for '${PROJECT_ID}' (got '${PROJECT_NUMBER}')." >&2
      exit 1
    fi
  fi
fi

WIF_MEMBER="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${WIF_POOL}/attribute.repo_env/${GITHUB_REPO}:staging"
gcloud_exec gcloud iam service-accounts add-iam-policy-binding "${DEPLOYER_EMAIL}" \
  --project="${PROJECT_ID}" \
  --role="roles/iam.workloadIdentityUser" \
  --member="${WIF_MEMBER}"

# Separated Secret Manager containers matched 1:1 with Cloud Run runtime requirements:
# - Web runtime receives app/session/telemetry secrets (never raw DB URL or Gemini key).
# - Worker runtime receives DB URL, Gemini key, and Supabase service key for private storage (never student session secret or telemetry bearer token).
for secret_name in staging-supabase-service-role-key staging-student-session-secret staging-observability-bearer-token; do
  ensure_secret_and_accessor "${secret_name}" "${WEB_RUNTIME_EMAIL}"
done

for secret_name in staging-ingestion-database-url staging-gemini-api-key staging-supabase-service-role-key; do
  ensure_secret_and_accessor "${secret_name}" "${WORKER_RUNTIME_EMAIL}"
done

echo "Provisioning steps complete (populate secret versions and pin STAGING_SECRET_VER_* before running deploy-staging.yml)."
