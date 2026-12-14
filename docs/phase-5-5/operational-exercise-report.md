# Phase 5.5 — Operational Readiness Exercise Report

**Runbooks Verified for Syntax / CI Simulation:** `CI_VALIDATED` ([`STAGING_DEPLOYMENT_AND_OPERATIONS_RUNBOOK.md`](../STAGING_DEPLOYMENT_AND_OPERATIONS_RUNBOOK.md), [`BACKUP_RECOVERY_RUNBOOK.md`](../BACKUP_RECOVERY_RUNBOOK.md), [`OBSERVABILITY_AND_INCIDENT_RUNBOOK.md`](../OBSERVABILITY_AND_INCIDENT_RUNBOOK.md))  
**Live Cloud Operational Exercises:** **`BLOCKED`** *(No cloud staging project or deployed services exist yet)*

---

## 1. Operational Procedure Validation Matrix

| Procedure | Automated / CI Evidence | Live Cloud Exercise Status | Identified Gap / Prerequisite |
| :--- | :--- | :---: | :--- |
| Staging Deployment & Traffic Rollback (`deploy-staging.yml`) | Validated script contracts (`phase54InfraContract.test.ts`) | **`BLOCKED`** | Needs GCP WIF secrets, Artifact Registry, and initial healthy Cloud Run revision (`OD-ARCH-01`). |
| Migration Failure Recovery (`apply-staging-migrations.sh`) | PG16 CI proved atomic rollback (`099_failing_atomicity_test.sql`) & `55P03` lock contention | **`CI_VALIDATED`** *(PG16)* / **`BLOCKED`** *(cloud)* | Register approved staging DB in `infra/staging/approved-db-targets.json`. |
| Web & Worker Restart / Readiness Degraded Probe | Tested `/api/ready` (`503` timeout) & worker `:8081/ready` (`503` after failures) | **`CI_VALIDATED`** *(local)* / **`BLOCKED`** *(cloud)* | Needs live Cloud Run revisions. |
| DB Connectivity Failure & Recovery (`/api/ready -> 503 -> 200`) | Tested DB probe timeout (`phase53SecurityAndResilience.test.ts`) | **`BLOCKED`** | Needs live Supabase DB restart/disconnect exercise. |
| Telemetry Delivery & Alert Thresholds | Tested redacted webhook POST & alert evaluator (`phase55StagingActivation.test.ts`) | **`BLOCKED`** | Needs external collector URL (`OD-OPS-01`). |
| Secret Rotation (`STAGING_SECRET_VER_*` bump) | Enforced explicit integer version pins (`deploy-staging.yml`) | **`BLOCKED`** | Needs Secret Manager versions provisioned. |
| Managed Backup / PITR Restoration | Logical `pg_dump`/`pg_restore` parity in CI (`verify-pg-recovery.sh`) | **`NOT_MEASURED`** | Needs Supabase Pro PITR add-on or Cloud SQL PITR (`OD-OPS-01`). |
| Alert Acknowledgement & Escalation Drill | Escalation ownership table documented (`STAGING_DEPLOYMENT_AND_OPERATIONS_RUNBOOK.md`) | **`BLOCKED`** | Needs named L1/L2 on-call operators assigned (`OD-OPS-01`). |
