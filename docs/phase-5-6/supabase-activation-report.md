# Phase 5.6 — Supabase Staging Activation Report

**SQL Migration Runner & PG16 Suite Status:** `CI_VALIDATED` ([`scripts/apply-staging-migrations.sh`](../../scripts/apply-staging-migrations.sh), [`migrationSqlValidator.ts`](../../src/infrastructure/db/migrationSqlValidator.ts), [`test_phase5_3_rls_and_integrity.sql`](../../tests/db/test_phase5_3_rls_and_integrity.sql))  
**Live Supabase Staging Activation:** **`BLOCKED`** *(no dedicated non-production Supabase project or `approvedStagingDbTargets` approved)*

---

## 1. Validation Status Matrix

| Supabase / PostgreSQL Check | CI Evidence (`PG16`) | Cloud Staging Status | Blocker / Prerequisite |
| :--- | :---: | :---: | :--- |
| PostgreSQL 16 compatibility & schema parity (`001`–`024`) | **`CI_VALIDATED`** | **`BLOCKED`** | Provision dedicated Supabase Pro project in `ap-south-1` (`OD-ARCH-01`). |
| Checksum-verified transactional migration runner (`schema_migrations`, advisory lock) | **`CI_VALIDATED`** *(rollback & atomicity tested in PG16)* | **`BLOCKED`** | Register non-prod DB target in `infra/staging/approved-db-targets.json`; configure `STAGING_MIGRATION_DB_URL`. |
| RLS policies & column-level privilege lockdown (`question_answer_keys`, `user_attempts`) | **`CI_VALIDATED`** | **`NOT_MEASURED`** *(live hosted RLS)* | Re-run RLS verification against live staging DB before load tests. |
| Separate DB credentials (`STAGING_MIGRATION_DB_URL` vs worker `staging-ingestion-database-url`) | **`CI_VALIDATED`** *(enforced by `phase56Preflight.ts`)* | **`BLOCKED`** | Create separate non-admin PostgreSQL role for ingestion worker. |
| Private Storage buckets (`exam-source-pdfs`, `exam-ingestion-artifacts`) | Contract defined | **`BLOCKED`** | Create private buckets in staging Supabase project (`public: false`). |
| Supavisor connection pooling & managed backup / PITR availability | Configured in runbooks | **`NOT_MEASURED`** | Verify Supavisor transaction/session ports and enable PITR add-on (`OD-OPS-01`). |
| Application (`/api/ready` `databaseReachable: true`) & Worker DB connectivity | **`CI_VALIDATED`** *(app probe & psycopg2 unit tests)* | **`NOT_MEASURED`** | Requires deployed Cloud Run services connected to staging Supabase. |
| Synthetic-only test data (zero real student/production records) | **`CI_VALIDATED`** | **`BLOCKED`** | Seed only deterministic `load_s_*` synthetic data when load harness runs. |
