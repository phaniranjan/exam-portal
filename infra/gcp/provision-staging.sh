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
APPROVED_ADMINS_CSV="${STAGING_APPROVED_PROJECT_ADMINS:-}"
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
    --approved-admin)
      [ "$#" -ge 2 ] || { echo "Missing value for --approved-admin" >&2; exit 2; }
      APPROVED_ADMINS_CSV="${APPROVED_ADMINS_CSV:+${APPROVED_ADMINS_CSV},}$2"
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

  local provider_json=""
  local err_file
  err_file="$(mktemp)"
  if provider_json="$(gcloud iam workload-identity-pools providers describe "${provider_id}" \
      --location="global" \
      --workload-identity-pool="${pool_id}" \
      --project="${PROJECT_ID}" \
      --format="json" 2>"$err_file")"; then
    rm -f "$err_file"
    PROVIDER_JSON="$provider_json" EXPECTED_GITHUB_REPO="${GITHUB_REPO}" node -e '
      let provider;
      try {
        provider = JSON.parse(process.env.PROVIDER_JSON || "");
      } catch {
        console.error("Existing OIDC WIF provider describe output was not valid JSON.");
        process.exit(1);
      }
      const expectedRepo = process.env.EXPECTED_GITHUB_REPO;
      if (provider.state !== "ACTIVE") {
        console.error("Existing OIDC WIF provider is not ACTIVE (state=" + String(provider.state) + ").");
        process.exit(1);
      }
      const issuerUri = provider.oidc && typeof provider.oidc.issuerUri === "string" ? provider.oidc.issuerUri : "";
      if (issuerUri !== "https://token.actions.githubusercontent.com") {
        console.error("Existing OIDC WIF provider has unexpected issuerUri: " + issuerUri);
        process.exit(1);
      }
      const mapping = provider.attributeMapping && typeof provider.attributeMapping === "object" ? provider.attributeMapping : {};
      if (mapping["google.subject"] !== "assertion.sub") {
        console.error("Existing OIDC WIF provider missing/invalid google.subject mapping.");
        process.exit(1);
      }
      if (mapping["attribute.repository"] !== "assertion.repository") {
        console.error("Existing OIDC WIF provider missing/invalid attribute.repository mapping.");
        process.exit(1);
      }
      if (mapping["attribute.environment"] !== "assertion.environment") {
        console.error("Existing OIDC WIF provider missing/invalid attribute.environment mapping.");
        process.exit(1);
      }
      const rawRepoEnv = typeof mapping["attribute.repo_env"] === "string" ? mapping["attribute.repo_env"].replace(/\s+/g, "") : "";
      if (
        rawRepoEnv !== "assertion.repository+\x27:\x27+assertion.environment" &&
        rawRepoEnv !== "assertion.repository+\":\"+assertion.environment"
      ) {
        console.error("Existing OIDC WIF provider missing/invalid attribute.repo_env mapping.");
        process.exit(1);
      }
      const cond = typeof provider.attributeCondition === "string" ? provider.attributeCondition.trim() : "";
      const exactMatch = cond.match(
        /^\s*assertion\.repository\s*==\s*([\x27"])([^\x27"]+)\1\s*&&\s*assertion\.environment\s*==\s*([\x27"])staging\3\s*$/
      );
      if (!exactMatch || exactMatch[2] !== expectedRepo) {
        console.error("Existing OIDC WIF provider has invalid or broad attributeCondition: " + cond);
        process.exit(1);
      }
    '
    echo "[VERIFIED] OIDC WIF provider verified (ACTIVE, issuer, exact condition, attribute mappings): ${provider_id}"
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

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

run_iam_audit() {
  local mode="$1"
  if [ "$DRY_RUN" = true ]; then
    echo "[DRY-RUN] node scripts/audit-staging-iam.mjs --mode ${mode} (project=${PROJECT_ID}, region=${REGION})"
    return 0
  fi

  local proj_pol ar_pol="" dep_pol="" web_sa_pol="" wrk_sa_pol="" web_cr_pol="" wrk_cr_pol=""
  local sec_pol_sr="" sec_pol_ss="" sec_pol_ob="" sec_pol_db="" sec_pol_gm=""

  proj_pol="$(gcloud projects get-iam-policy "${PROJECT_ID}" --format="json")"

  fetch_optional_policy() {
    local out_var="$1"
    shift
    local err_f out_val err_txt
    err_f="$(mktemp)"
    if out_val="$("$@" 2>"$err_f")"; then
      rm -f "$err_f"
      printf -v "$out_var" '%s' "$out_val"
      return 0
    fi
    err_txt="$(cat "$err_f")"
    rm -f "$err_f"
    if is_not_found_error "$err_txt"; then
      printf -v "$out_var" '%s' "null"
      return 0
    fi
    echo "Failed reading IAM policy via '$*': ${err_txt}" >&2
    return 1
  }

  fetch_optional_policy ar_pol gcloud artifacts repositories get-iam-policy "${ARTIFACT_REPO}" --location="${REGION}" --project="${PROJECT_ID}" --format="json"
  fetch_optional_policy dep_pol gcloud iam service-accounts get-iam-policy "${DEPLOYER_EMAIL}" --project="${PROJECT_ID}" --format="json"
  fetch_optional_policy web_sa_pol gcloud iam service-accounts get-iam-policy "${WEB_RUNTIME_EMAIL}" --project="${PROJECT_ID}" --format="json"
  fetch_optional_policy wrk_sa_pol gcloud iam service-accounts get-iam-policy "${WORKER_RUNTIME_EMAIL}" --project="${PROJECT_ID}" --format="json"
  fetch_optional_policy sec_pol_sr gcloud secrets get-iam-policy "staging-supabase-service-role-key" --project="${PROJECT_ID}" --format="json"
  fetch_optional_policy sec_pol_ss gcloud secrets get-iam-policy "staging-student-session-secret" --project="${PROJECT_ID}" --format="json"
  fetch_optional_policy sec_pol_ob gcloud secrets get-iam-policy "staging-observability-bearer-token" --project="${PROJECT_ID}" --format="json"
  fetch_optional_policy sec_pol_db gcloud secrets get-iam-policy "staging-ingestion-database-url" --project="${PROJECT_ID}" --format="json"
  fetch_optional_policy sec_pol_gm gcloud secrets get-iam-policy "staging-gemini-api-key" --project="${PROJECT_ID}" --format="json"
  fetch_optional_policy web_cr_pol gcloud run services get-iam-policy "exam-portal-web-staging" --region="${REGION}" --project="${PROJECT_ID}" --format="json"
  fetch_optional_policy wrk_cr_pol gcloud run services get-iam-policy "exam-portal-ingestion-staging" --region="${REGION}" --project="${PROJECT_ID}" --format="json"

  local audit_payload
  audit_payload="$(
    AUDIT_PROJECT_ID="${PROJECT_ID}" \
    AUDIT_PROJECT_NUMBER="${PROJECT_NUMBER}" \
    AUDIT_GITHUB_REPO="${GITHUB_REPO}" \
    AUDIT_REGION="${REGION}" \
    AUDIT_ARTIFACT_REPO="${ARTIFACT_REPO}" \
    AUDIT_APPROVED_ADMINS="${APPROVED_ADMINS_CSV}" \
    AUDIT_PROJ_POL="${proj_pol:-null}" \
    AUDIT_AR_POL="${ar_pol:-null}" \
    AUDIT_DEP_POL="${dep_pol:-null}" \
    AUDIT_WEB_SA_POL="${web_sa_pol:-null}" \
    AUDIT_WRK_SA_POL="${wrk_sa_pol:-null}" \
    AUDIT_SEC_SR="${sec_pol_sr:-null}" \
    AUDIT_SEC_SS="${sec_pol_ss:-null}" \
    AUDIT_SEC_OB="${sec_pol_ob:-null}" \
    AUDIT_SEC_DB="${sec_pol_db:-null}" \
    AUDIT_SEC_GM="${sec_pol_gm:-null}" \
    AUDIT_WEB_CR_POL="${web_cr_pol:-null}" \
    AUDIT_WRK_CR_POL="${wrk_cr_pol:-null}" \
    node -e '
      const parseOpt = (v) => (!v || v === "null" ? null : JSON.parse(v));
      const approvedProjectAdmins = (process.env.AUDIT_APPROVED_ADMINS || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      console.log(JSON.stringify({
        projectId: process.env.AUDIT_PROJECT_ID,
        projectNumber: process.env.AUDIT_PROJECT_NUMBER,
        githubRepo: process.env.AUDIT_GITHUB_REPO,
        region: process.env.AUDIT_REGION,
        artifactRepo: process.env.AUDIT_ARTIFACT_REPO,
        approvedProjectAdmins,
        projectPolicy: JSON.parse(process.env.AUDIT_PROJ_POL || "{}"),
        artifactRepoPolicy: parseOpt(process.env.AUDIT_AR_POL),
        serviceAccountPolicies: {
          deployer: parseOpt(process.env.AUDIT_DEP_POL),
          webRuntime: parseOpt(process.env.AUDIT_WEB_SA_POL),
          workerRuntime: parseOpt(process.env.AUDIT_WRK_SA_POL),
        },
        secretPolicies: {
          "staging-supabase-service-role-key": parseOpt(process.env.AUDIT_SEC_SR),
          "staging-student-session-secret": parseOpt(process.env.AUDIT_SEC_SS),
          "staging-observability-bearer-token": parseOpt(process.env.AUDIT_SEC_OB),
          "staging-ingestion-database-url": parseOpt(process.env.AUDIT_SEC_DB),
          "staging-gemini-api-key": parseOpt(process.env.AUDIT_SEC_GM),
        },
        cloudRunPolicies: {
          web: parseOpt(process.env.AUDIT_WEB_CR_POL),
          worker: parseOpt(process.env.AUDIT_WRK_CR_POL),
        },
      }));
    '
  )"

  printf '%s' "$audit_payload" | node "${REPO_ROOT}/scripts/audit-staging-iam.mjs" --mode "$mode"
}

ensure_cloud_run_bootstrap() {
  local service_name="$1"
  local runtime_email="$2"
  local port="$3"
  local visibility="$4"
  local auth_flag="--no-allow-unauthenticated"
  if [ "$visibility" = "public" ]; then
    auth_flag="--allow-unauthenticated"
  fi

  if [ "$DRY_RUN" = true ]; then
    gcloud_exec gcloud run deploy "${service_name}" \
      --image="us-docker.pkg.dev/cloudrun/container/hello" \
      --service-account="${runtime_email}" \
      --region="${REGION}" \
      --project="${PROJECT_ID}" \
      --port="${port}" \
      "${auth_flag}" \
      --quiet
    if [ "$visibility" = "private" ]; then
      echo "[DRY-RUN] bash scripts/bind-staging-worker-invoker.sh --project-id ${PROJECT_ID} --region ${REGION} --deployer-sa ${DEPLOYER_EMAIL} --worker-rt-sa ${runtime_email}"
    fi
    gcloud_exec gcloud run services add-iam-policy-binding "${service_name}" \
      --region="${REGION}" \
      --project="${PROJECT_ID}" \
      --member="serviceAccount:${DEPLOYER_EMAIL}" \
      --role="roles/run.developer"
    return 0
  fi

  local err_file
  err_file="$(mktemp)"
  if gcloud run services describe "${service_name}" --region="${REGION}" --project="${PROJECT_ID}" --format="value(status.url)" >/dev/null 2>"$err_file"; then
    rm -f "$err_file"
    echo "[VERIFIED] Cloud Run service exists: ${service_name}"
  else
    local err_msg
    err_msg="$(cat "$err_file")"
    rm -f "$err_file"
    if is_not_found_error "$err_msg"; then
      gcloud run deploy "${service_name}" \
        --image="us-docker.pkg.dev/cloudrun/container/hello" \
        --service-account="${runtime_email}" \
        --region="${REGION}" \
        --project="${PROJECT_ID}" \
        --port="${port}" \
        "${auth_flag}" \
        --quiet >/dev/null
      echo "[CREATED] Cloud Run bootstrap service created: ${service_name} (${visibility})"
    else
      echo "Failed to inspect Cloud Run service '${service_name}': ${err_msg}" >&2
      return 1
    fi
  fi

  if [ "$visibility" = "private" ]; then
    bash "${REPO_ROOT}/scripts/bind-staging-worker-invoker.sh" \
      --project-id "${PROJECT_ID}" \
      --region "${REGION}" \
      --deployer-sa "${DEPLOYER_EMAIL}" \
      --worker-rt-sa "${runtime_email}"
  fi

  gcloud run services add-iam-policy-binding "${service_name}" \
    --region="${REGION}" \
    --project="${PROJECT_ID}" \
    --member="serviceAccount:${DEPLOYER_EMAIL}" \
    --role="roles/run.developer" >/dev/null
}

echo "=== Provisioning GCP staging prerequisites (project=${PROJECT_ID}, region=${REGION}, repo=${GITHUB_REPO}, dry_run=${DRY_RUN}) ==="

if [ "$DRY_RUN" = true ]; then
  if [ -z "$PROJECT_NUMBER" ]; then
    PROJECT_NUMBER="<PROJECT_NUMBER>"
  fi
else
  ACTUAL_PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format="value(projectNumber)" | tr -d '[:space:]')"
  if [[ ! "$ACTUAL_PROJECT_NUMBER" =~ ^[1-9][0-9]*$ ]]; then
    echo "Failed to resolve valid numeric project number for '${PROJECT_ID}' (got '${ACTUAL_PROJECT_NUMBER}')." >&2
    exit 1
  fi
  if [ -n "$PROJECT_NUMBER" ] && [ "$PROJECT_NUMBER" != "$ACTUAL_PROJECT_NUMBER" ]; then
    echo "Supplied --project-number '${PROJECT_NUMBER}' does not match actual GCP project number '${ACTUAL_PROJECT_NUMBER}' for '${PROJECT_ID}'." >&2
    exit 1
  fi
  PROJECT_NUMBER="$ACTUAL_PROJECT_NUMBER"
fi

# Read-only IAM policy audit BEFORE any IAM mutations: detects inherited project grants or unwanted pre-existing bindings.
run_iam_audit "preMutation"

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

# Least-privilege deployer bindings (never project-level roles/run.developer or roles/iam.serviceAccountTokenCreator):
# 1. Repository-scoped Artifact Registry writer.
gcloud_exec gcloud artifacts repositories add-iam-policy-binding "${ARTIFACT_REPO}" \
  --location="${REGION}" \
  --project="${PROJECT_ID}" \
  --member="serviceAccount:${DEPLOYER_EMAIL}" \
  --role="roles/artifactregistry.writer"

# 2. Runtime impersonation restricted strictly to the web and worker runtime SAs.
gcloud_exec gcloud iam service-accounts add-iam-policy-binding "${WEB_RUNTIME_EMAIL}" \
  --member="serviceAccount:${DEPLOYER_EMAIL}" \
  --role="roles/iam.serviceAccountUser" \
  --project="${PROJECT_ID}"

gcloud_exec gcloud iam service-accounts add-iam-policy-binding "${WORKER_RUNTIME_EMAIL}" \
  --member="serviceAccount:${DEPLOYER_EMAIL}" \
  --role="roles/iam.serviceAccountUser" \
  --project="${PROJECT_ID}"

# Workload Identity Federation scoped strictly to repo_env == <GITHUB_REPO>:staging.
# roles/iam.workloadIdentityUser already includes iam.serviceAccounts.getOpenIdToken for CI OIDC probes;
# do NOT grant broader roles/iam.serviceAccountTokenCreator.
ensure_wif_pool "${WIF_POOL}"
ensure_wif_provider "${WIF_POOL}" "${WIF_PROVIDER}"

WIF_MEMBER="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${WIF_POOL}/attribute.repo_env/${GITHUB_REPO}:staging"
gcloud_exec gcloud iam service-accounts add-iam-policy-binding "${DEPLOYER_EMAIL}" \
  --project="${PROJECT_ID}" \
  --role="roles/iam.workloadIdentityUser" \
  --member="${WIF_MEMBER}"

# Separated Secret Manager containers matched 1:1 with Cloud Run runtime requirements.
# Temporary documented exception: staging-supabase-service-role-key is shared by web-rt and worker-rt
# pending separate follow-up to migrate PrivateSupabaseStorageClient to scoped object-storage credentials.
for secret_name in staging-supabase-service-role-key staging-student-session-secret staging-observability-bearer-token; do
  ensure_secret_and_accessor "${secret_name}" "${WEB_RUNTIME_EMAIL}"
done

for secret_name in staging-ingestion-database-url staging-gemini-api-key staging-supabase-service-role-key; do
  ensure_secret_and_accessor "${secret_name}" "${WORKER_RUNTIME_EMAIL}"
done

# Owner/bootstrap creates Cloud Run service placeholders and initial IAM policies, then grants ONLY
# service-level roles/run.developer to exam-portal-staging-deployer so routine CI never needs setIamPolicy.
ensure_cloud_run_bootstrap "exam-portal-web-staging" "${WEB_RUNTIME_EMAIL}" 3000 "public"
ensure_cloud_run_bootstrap "exam-portal-ingestion-staging" "${WORKER_RUNTIME_EMAIL}" 8081 "private"

# Post-provisioning verification confirming all expected least-privilege bindings and zero drift.
run_iam_audit "postProvision"

echo "Provisioning steps complete (populate secret versions and pin STAGING_SECRET_VER_* before running deploy-staging.yml)."
