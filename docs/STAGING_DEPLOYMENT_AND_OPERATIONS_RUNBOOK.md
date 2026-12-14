# Staging Deployment, Operations & Readiness Runbook — Exam Portal

**Applies To:** Non-Production Staging Environment (`APP_ENV=staging`)  
**Automation:** [`.github/workflows/deploy-staging.yml`](../.github/workflows/deploy-staging.yml), [`scripts/apply-staging-migrations.sh`](../scripts/apply-staging-migrations.sh), [`scripts/verify-deployed-staging.mjs`](../scripts/verify-deployed-staging.mjs)

---

## 1. Deployment Procedure (Git-Traceable Staging Release)

1. Verify `main` PR Validation and Post-Merge Regression workflows are passing for the target commit SHA.
2. Validate staging environment config: `node scripts/validate-staging-env.mjs --require-worker`.
3. Apply pending checksum-verified SQL migrations before shifting traffic:
   `bash scripts/apply-staging-migrations.sh --db-url "$STAGING_MIGRATION_DB_URL"`
   *(Supported Migration SQL Subset: migrations MUST execute cleanly inside one atomic `BEGIN; ... COMMIT;` block with at most one optional leading `BEGIN;` and one optional trailing `COMMIT;`. Non-transactional statements — including `CONCURRENTLY` indexes, `VACUUM`, `CLUSTER`, `ALTER SYSTEM`, `CREATE/DROP DATABASE`, `ALTER TYPE ... ADD VALUE`, and mid-file `BEGIN`/`COMMIT`/`ROLLBACK` — are rejected fail-closed by `src/infrastructure/db/migrationSqlValidator.ts`.)*
4. Trigger `.github/workflows/deploy-staging.yml` with `git_ref=<commit_sha>` and `deploy_provider=gcp_cloud_run`.
5. Run post-deploy endpoint & security verification against exact commit SHA (`--profile FULL_STAGING` when `STAGING_WORKER_URL` and `OBSERVABILITY_WEBHOOK_URL` are present, or `--profile WEB_ONLY` otherwise):
   `node scripts/run-phase55-staging-validation.mjs --profile FULL_STAGING --url "$STAGING_APP_ORIGIN" --worker-url "$STAGING_WORKER_URL" --telemetry-url "$OBSERVABILITY_WEBHOOK_URL" --commit-sha "<commit_sha>"`
6. Confirm IAM-authenticated ingestion worker `/health` (`200`) and `/ready` (`200` and `ready: true`) on port `8081` using a Cloud Run OIDC identity token (`gcloud auth print-identity-token --audiences="$STAGING_WORKER_URL"`).

---

## 2. Rollback & Migration Failure Handling

- **Application Container Rollback:** Re-run `.github/workflows/deploy-staging.yml` with `rollback_revision=<previous-healthy-cloud-run-revision>` (routes 100% traffic back immediately) and verify `GET /api/health` + `GET /api/ready`.
- **Migration Failure Handling:** Because `apply-staging-migrations.sh` executes prior to container traffic switch with `ON_ERROR_STOP=1`, any failing migration aborts deployment cleanly without routing users to incompatible code.
- **Destructive Schema Rollback Caution:** Never run `supabase/rollbacks/*` blindly against shared staging if `attempt_evaluations`, `auth_sessions`, or audit records exist (triggers enforce append-only history). Restore from managed snapshot / ephemeral DB reset instead (`docs/BACKUP_RECOVERY_RUNBOOK.md`).

---

## 3. Secret Rotation, Access Control & Environment Teardown

- **Secret Rotation (`STUDENT_SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `OBSERVABILITY_BEARER_TOKEN`):**
  1. Create a new explicit Secret Manager version for the rotated key, update the corresponding numeric `STAGING_SECRET_VER_*` pin (and GitHub `staging` secret if used by CI tasks) — never use mutable `:latest` references.
  2. Redeploy staging web + worker containers so Cloud Run rolls out revisions pinned to the explicit secret version.
  3. Note: Rotating `STUDENT_SESSION_SECRET` immediately invalidates active `ep-student-session` cookies cleanly (`401`), requiring fresh student login without altering attempt deadlines.
  4. Verify zero secret references remain in logs (`lib/safeLogging.ts`) or client assets (`npm run verify:bundle`).
- **Staging Access Management:** Restrict GitHub `staging` environment deployments to repository maintainers (`workflow_dispatch`), keep Supabase SQL/service keys restricted to server Secret Manager, keep `exam-portal-ingestion-staging` private (`--no-allow-unauthenticated`), and ban any real student PII or live minor accounts in staging.
- **Staging Teardown Procedure:**
  1. Disable external ingress / delete staging Cloud Run services (`exam-portal-web-staging`, `exam-portal-ingestion-staging`).
  2. Export any retained anonymous test telemetry logs if needed, then delete the staging Supabase project and private storage buckets (`exam-source-pdfs`, `exam-ingestion-artifacts`).
  3. Remove the staging origins from `load-tests/config/approved-targets.json` and `infra/staging/approved-service-targets.json`, and revoke staging GitHub environment secrets.

---

## 4. Operational Ownership & Escalation

| Tier | Responsibility | Primary Artifact / Alert Target |
| :--- | :--- | :--- |
| **L1 — Release Operator / On-Call** | Monitor `/api/health`, `/api/ready`, worker `/ready`, alert rules (`infra/observability/alert-rules.json`) | `docs/OBSERVABILITY_AND_INCIDENT_RUNBOOK.md` |
| **L2 — Database & Security Owner** | Investigate PG pool exhaustion, RLS alerts, auth bursts, or PITR restore execution | `docs/BACKUP_RECOVERY_RUNBOOK.md` |
| **Executive / Legal Gate (`OD-PRD-01`, `OD-ARCH-01`)** | Account-owner cloud budget approval & DPDP legal sign-off prior to any minor pilot | `docs/PHASE_5_4_COMPLETION_REPORT.md` |

---

## 5. Operational Readiness Checklist

| Item | Evidence Reference | Status |
| :--- | :--- | :---: |
| Portable Web & Ingestion OCI Containers (`non-root`, `verify:bundle`, `poppler-utils`) | `Dockerfile`, `ingestion/Dockerfile`, `infra/staging/docker-compose.staging.yml` | **`IMPLEMENTED`** |
| Fail-Closed Env Validation & Secret Isolation | `src/infrastructure/config/runtimeConfig.ts`, `tests/infrastructure/runtimeConfig.test.ts` | **`CI_VALIDATED`** |
| Checksum-Verified Controlled DB Migration Runner (`schema_migrations`) | `scripts/apply-staging-migrations.sh`, `tests/db/test_phase5_4_migrations_and_config.sh` | **`CI_VALIDATED`** |
| Staging CI/CD Deployment, Commit SHA Traceability & Rollback Workflow | `.github/workflows/deploy-staging.yml`, `src/infrastructure/deployment/stagingVerifier.ts` | **`CI_VALIDATED`** |
| Worker `/health` + `/ready` HTTP Probe & Secret-Redacted Telemetry Sink | `ingestion/worker/health.py`, `lib/operationalObservability.ts`, `infra/observability/alert-rules.json` | **`CI_VALIDATED`** |
| Cloud Staging Infrastructure Provisioning (`Compute`, `DB`, `Storage`) | `docs/STAGING_ENVIRONMENT_CONFIG.md` | **`BLOCKED`** *(no cloud credentials/budget)* |
| Live Staging Deployment & Deployed Endpoint Security Re-Validation | `docs/PHASE_5_4_COMPLETION_REPORT.md` | **`BLOCKED`** *(awaiting provisioning)* |
| Managed Cloud PITR Restore Timing (`RPO` / `RTO`) | `docs/PHASE_5_4_MANAGED_BACKUP_PITR_REPORT.md` | **`NOT_MEASURED`** |
| Live Staging `100`-VU & `500`-VU Performance Tests | `docs/PHASE_5_4_STAGING_PERFORMANCE_REPORT.md` | **`BLOCKED` / `NOT_MEASURED`** |
| Closed Student Pilot & Public Production Launch | `docs/PHASE_5_4_COMPLETION_REPORT.md` | **`NOT_APPROVED`** |
