# Phase 5.5 — Cloud Resource Inventory

**Provisioning Automation Status:** `IMPLEMENTED` / `CI_VALIDATED` ([`infra/gcp/provision-staging.sh`](../../infra/gcp/provision-staging.sh), [`infra/staging/staging-inventory.json`](../../infra/staging/staging-inventory.json))  
**Cloud Resource Status:** **`BLOCKED`** *(not `STAGING_PROVISIONED` — zero cloud accounts, billing approvals, or secrets exist in this workspace)*

---

## 1. Staging Infrastructure Inventory (`asia-south1` / `ap-south-1`)

| Resource Name | Provider & Service | Region | Purpose | Owner | Est. Cost / Mo (USD) | Actual Status | Cleanup Procedure |
| :--- | :--- | :---: | :--- | :--- | :---: | :---: | :--- |
| `exam-portal-web-staging` | Google Cloud Run (port `3000`) | `asia-south1` | Next.js SSR + API-first backend (`ALLOW_UNAUTHENTICATED_DEMO=false`) | Pending account owner (`OD-ARCH-01`) | \$4.00–\$10.00 | **`BLOCKED`** | `gcloud run services delete exam-portal-web-staging --region=asia-south1 --project=<PROJECT_ID> --quiet` |
| `exam-portal-ingestion-staging` | Google Cloud Run (`--no-allow-unauthenticated`, port `8081`) | `asia-south1` | Asynchronous Python PDF/Gemini worker + minimal `/health` & `/ready` | Pending account owner (`OD-ARCH-01`) | \$3.00–\$8.00 | **`BLOCKED`** | `gcloud run services delete exam-portal-ingestion-staging --region=asia-south1 --project=<PROJECT_ID> --quiet` |
| `exam-portal-staging` | Google Artifact Registry (Docker) | `asia-south1` | Immutable commit-SHA OCI image storage | Pending account owner (`OD-ARCH-01`) | \$0.50–\$2.00 | **`BLOCKED`** | `gcloud artifacts repositories delete exam-portal-staging --location=asia-south1 --project=<PROJECT_ID> --quiet` |
| `github-staging-pool` / `exam-portal-staging-deployer` / `exam-portal-staging-web-rt` / `exam-portal-staging-worker-rt` / `staging-*` secrets | Google Cloud IAM WIF & Secret Manager | `asia-south1` | Keyless GitHub Actions `attribute.repo_env` WIF (`roles/iam.workloadIdentityUser`), service-level `roles/run.developer`, repo-scoped AR push, separated web/worker secret accessors (`staging-supabase-service-role-key` shared temporarily until storage key follow-up), direct project & resource IAM drift audit (org/folder ancestry checked separately) | Pending account owner (`OD-ARCH-01`) | \$0.50–\$1.00 | **`BLOCKED`** | Delete `staging-*` secrets + deployer/web-rt/worker-rt SAs + `gcloud iam workload-identity-pools delete github-staging-pool --location=global` |
| `exam-portal-staging-db` | Supabase Pro + Supavisor | `ap-south-1` | Managed PostgreSQL 16, Auth, RLS, transaction pooling, PITR add-on verification | Pending account owner (`OD-ARCH-01`) | \$25.00–\$125.00 *(+PITR when enabled)* | **`NOT_APPROVED`** | Delete staging Supabase project after exporting anonymous test logs |
| `exam-source-pdfs`, `exam-ingestion-artifacts` | Supabase Storage (Private Buckets) | `ap-south-1` | Private raw PDFs & diagram crops | Pending account owner (`OD-ARCH-01`) | Included / ~\$1.00 | **`BLOCKED`** | Empty and delete buckets before deleting Supabase project |
| `staging-observability-sink` | External HTTPS Collector / Cloud Monitoring | `asia-south1` | Secret-redacted telemetry alerts & readiness checks | Pending ops owner (`OD-OPS-01`) | \$0.00–\$15.00 | **`BLOCKED`** | Delete collector webhook & bearer secret |

**Total Estimated Monthly Staging Ceiling:** **~\$33.00–\$162.00/mo** depending on whether Supabase PITR add-on (`~\$100/mo`) stays active during recovery testing vs ephemeral snapshot testing. **Actual live spend incurred in Phase 5.5:** **\$0.00** (no paid resources provisioned).

---

## 2. Exact Manual Unblock & Provisioning Commands (Account Owner)

1. Approve GCP billing project (`<STAGING_GCP_PROJECT_ID>`) and monthly ceiling, plus dedicated non-production Supabase Pro project in `ap-south-1`.
2. Execute idempotent GCP setup (inspect first with `--dry-run`):
   `bash infra/gcp/provision-staging.sh --project-id <STAGING_GCP_PROJECT_ID> --github-repo phaniranjan/exam-portal --region asia-south1`
3. Upload secret payloads to the 5 Secret Manager secrets (`staging-supabase-service-role-key`, `staging-student-session-secret`, `staging-observability-bearer-token`, `staging-ingestion-database-url`, `staging-gemini-api-key`) and record exact numeric versions (`1`, `2`, ...) in GitHub `staging` environment variables `STAGING_SECRET_VER_*`.
4. Create private buckets `exam-source-pdfs` and `exam-ingestion-artifacts` in the staging Supabase project.
5. Add approved non-production staging URLs and DB host/database via reviewed PR to `load-tests/config/approved-targets.json`, `infra/staging/approved-service-targets.json`, and `infra/staging/approved-db-targets.json`.
