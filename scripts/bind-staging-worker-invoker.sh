#!/usr/bin/env bash
set -euo pipefail

# Idempotently binds and verifies roles/run.invoker on the private staging ingestion worker
# strictly for the staging deployer service account (never allUsers / allAuthenticatedUsers).

PROJECT_ID="${STAGING_GCP_PROJECT_ID:-}"
REGION="${STAGING_GCP_REGION:-asia-south1}"
SERVICE_NAME="exam-portal-ingestion-staging"
DEPLOYER_SA=""
WORKER_RUNTIME_SA=""
VERIFY_ONLY=false

while [ "$#" -gt 0 ]; do
  case "$1" in
    --project-id)
      [ "$#" -ge 2 ] || { echo "Missing value for --project-id" >&2; exit 2; }
      PROJECT_ID="$2"
      shift 2
      ;;
    --region)
      [ "$#" -ge 2 ] || { echo "Missing value for --region" >&2; exit 2; }
      REGION="$2"
      shift 2
      ;;
    --service)
      [ "$#" -ge 2 ] || { echo "Missing value for --service" >&2; exit 2; }
      SERVICE_NAME="$2"
      shift 2
      ;;
    --deployer-sa)
      [ "$#" -ge 2 ] || { echo "Missing value for --deployer-sa" >&2; exit 2; }
      DEPLOYER_SA="$2"
      shift 2
      ;;
    --worker-rt-sa)
      [ "$#" -ge 2 ] || { echo "Missing value for --worker-rt-sa" >&2; exit 2; }
      WORKER_RUNTIME_SA="$2"
      shift 2
      ;;
    --verify-only)
      VERIFY_ONLY=true
      shift 1
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$PROJECT_ID" ]; then
  echo "Missing --project-id." >&2
  exit 1
fi

case "${PROJECT_ID,,}" in
  *prod*|*production*|*live*)
    echo "Refusing worker invoker binding against protected production project ID: ${PROJECT_ID}" >&2
    exit 1
    ;;
esac

case "$REGION" in
  asia-south1|asia-south2)
    ;;
  *)
    echo "Refusing unapproved GCP region '${REGION}'." >&2
    exit 1
    ;;
esac

if [ -z "$DEPLOYER_SA" ]; then
  DEPLOYER_SA="exam-portal-staging-deployer@${PROJECT_ID}.iam.gserviceaccount.com"
fi
if [ -z "$WORKER_RUNTIME_SA" ]; then
  WORKER_RUNTIME_SA="exam-portal-staging-worker-rt@${PROJECT_ID}.iam.gserviceaccount.com"
fi

WORKER_URL="$(gcloud run services describe "${SERVICE_NAME}" \
  --region="${REGION}" \
  --project="${PROJECT_ID}" \
  --format="value(status.url)" | tr -d '[:space:]')"

if [ -z "$WORKER_URL" ]; then
  echo "Cloud Run worker service '${SERVICE_NAME}' URL could not be resolved." >&2
  exit 1
fi

ACTUAL_WORKER_SA="$(gcloud run services describe "${SERVICE_NAME}" \
  --region="${REGION}" \
  --project="${PROJECT_ID}" \
  --format="value(spec.template.spec.serviceAccountName)" | tr -d '[:space:]')"

if [ -n "$ACTUAL_WORKER_SA" ] && [ "$ACTUAL_WORKER_SA" != "$WORKER_RUNTIME_SA" ]; then
  echo "Worker service '${SERVICE_NAME}' runtime SA drift: expected '${WORKER_RUNTIME_SA}', got '${ACTUAL_WORKER_SA}'." >&2
  exit 1
fi

verify_invoker_policy() {
  local policy_json
  policy_json="$(gcloud run services get-iam-policy "${SERVICE_NAME}" \
    --region="${REGION}" \
    --project="${PROJECT_ID}" \
    --format="json")"

  POLICY_JSON="$policy_json" EXPECTED_MEMBER="serviceAccount:${DEPLOYER_SA}" node -e '
    const policy = JSON.parse(process.env.POLICY_JSON || "{}");
    const bindings = Array.isArray(policy.bindings) ? policy.bindings : [];
    const expectedMember = process.env.EXPECTED_MEMBER;
    for (const b of bindings) {
      const members = Array.isArray(b.members) ? b.members : [];
      if (members.includes("allUsers") || members.includes("allAuthenticatedUsers")) {
        console.error("Worker service exposes disallowed public/broad IAM member on " + String(b.role));
        process.exit(2);
      }
      if (b.role === "roles/run.invoker") {
        const unexpected = members.filter((m) => m !== expectedMember);
        if (unexpected.length > 0) {
          console.error("Worker roles/run.invoker contains unexpected members: " + unexpected.join(", "));
          process.exit(2);
        }
      }
    }
    const invoker = bindings.find((b) => b.role === "roles/run.invoker");
    const invokerMembers = Array.isArray(invoker?.members) ? invoker.members : [];
    if (!invokerMembers.includes(expectedMember)) {
      process.exit(3);
    }
  '
}

set +e
verify_invoker_policy
VERIFY_STATUS=$?
set -e

if [ "$VERIFY_STATUS" -eq 0 ]; then
  echo "[VERIFIED] Private worker roles/run.invoker strictly verified for ${DEPLOYER_SA} (${WORKER_URL%/})"
  exit 0
elif [ "$VERIFY_STATUS" -eq 2 ] || [ "$VERIFY_STATUS" -ne 3 ]; then
  echo "Worker IAM policy validation failed fail-closed (status=${VERIFY_STATUS})." >&2
  exit 1
fi

if [ "$VERIFY_ONLY" = true ]; then
  echo "Worker service '${SERVICE_NAME}' lacks required roles/run.invoker binding for '${DEPLOYER_SA}'." >&2
  exit 1
fi

gcloud run services add-iam-policy-binding "${SERVICE_NAME}" \
  --region="${REGION}" \
  --project="${PROJECT_ID}" \
  --member="serviceAccount:${DEPLOYER_SA}" \
  --role="roles/run.invoker" >/dev/null

verify_invoker_policy
echo "[BOUND & VERIFIED] Granted private worker roles/run.invoker strictly to ${DEPLOYER_SA} (${WORKER_URL%/})"
