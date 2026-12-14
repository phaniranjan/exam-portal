# Phase 5.6 — Deployment Rollback & Resource Teardown Report

**Rollback Automation Status:** `CI_VALIDATED` ([`.github/workflows/deploy-staging.yml`](../../.github/workflows/deploy-staging.yml))  
**Live Rollback / Teardown Execution:** **`BLOCKED`** *(no live Cloud Run revisions or Supabase project exist)*

---

## 1. Deployment Rollback Procedure (`deploy-staging.yml`)

1. Re-run `.github/workflows/deploy-staging.yml` (`workflow_dispatch`) setting `deploy_provider=gcp_cloud_run` and `rollback_revision=<previous-healthy-cloud-run-revision>`.
2. Workflow executes `gcloud run services update-traffic exam-portal-web-staging --to-revisions="$ROLLBACK_REV=100"` using service-level `roles/run.developer` (zero IAM policy mutation).
3. Workflow runs `scripts/verify-deployed-staging.mjs --url "$STAGING_BASE_URL"` and uploads `staging-validation-result.json` + `staging-deployment-traceability.json`.
4. **Live Status:** **`NOT_MEASURED`** *(requires two deployed revisions on GCP Cloud Run)*.

---

## 2. Safe Resource Teardown Procedure (Non-Production Only)

1. **Refuse Production Targets:** All teardown commands require explicit staging project ID (`*prod*`/`*production*` blocked).
2. **Cloud Run & Artifact Registry Cleanup:**
   - `gcloud run services delete exam-portal-web-staging --region=asia-south1 --project=<PROJECT_ID> --quiet`
   - `gcloud run services delete exam-portal-ingestion-staging --region=asia-south1 --project=<PROJECT_ID> --quiet`
   - `gcloud artifacts repositories delete exam-portal-staging --location=asia-south1 --project=<PROJECT_ID> --quiet`
3. **IAM & Secret Cleanup:**
   - Delete `staging-*` Secret Manager containers, `exam-portal-staging-{deployer,web-rt,worker-rt}` service accounts, and `github-staging-pool`.
   - Remove staging URLs/DB hosts from `load-tests/config/approved-targets.json`, `infra/staging/approved-service-targets.json`, and `infra/staging/approved-db-targets.json`; delete GitHub `staging` environment secrets.
4. **Supabase Staging Cleanup:** Export any needed anonymous logs, empty `exam-source-pdfs` / `exam-ingestion-artifacts`, and delete the non-production Supabase project.
