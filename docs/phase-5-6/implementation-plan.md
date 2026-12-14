# Phase 5.6 — Live Cloud Staging Activation & Deployment Implementation Plan

**Branch:** `feat/phase5-6-live-staging-activation`  
**Base (`main`):** `7ef83024c2d751b6790e1dcbc32148fd936ff572` (PR #49 — Phase 5.5 merged `2026-12-14T18:18:17Z`)  
**Architectural Constraints:** [ADR-001](../decisions/ADR-001-modular-monolith.md), [ADR-008](../decisions/ADR-008-cloud-provider-strategy.md), [ADR-009](../decisions/ADR-009-multilingual-support.md), [ADR-010](../decisions/ADR-010-mobile-client-architecture.md), [ADR-011](../decisions/ADR-011-question-bank-and-mock-generation.md)

---

## 1. Mandatory Preflight Reconnaissance & Gap Assessment

### 1.1 Existing Capabilities Reused (Zero Duplication)
- **GCP Bootstrap, WIF & IAM Hardening:** `infra/gcp/provision-staging.sh`, `scripts/bind-staging-worker-invoker.sh`, `src/infrastructure/deployment/gcpIamAudit.ts`, `scripts/audit-staging-iam.mjs`, and `infra/staging/staging-inventory.json`.
- **Deployment Traceability & CI/CD:** `.github/workflows/deploy-staging.yml` (`git rev-parse HEAD` via `scripts/resolve-deploy-commit.sh`, service-level `roles/run.developer`, OIDC worker probing, deployment traceability artifact upload).
- **Controlled DB Migrations & RLS Verification:** `scripts/apply-staging-migrations.sh`, `src/infrastructure/db/migrationSqlValidator.ts`, `infra/staging/approved-db-targets.json`, `scripts/verify-pg-recovery.sh`, and `tests/db/test_phase5_3_rls_and_integrity.sql`.
- **Activation Validation Suite:** `src/infrastructure/deployment/stagingVerifier.ts`, `src/infrastructure/deployment/responseLeakValidator.ts`, `src/infrastructure/deployment/stagingActivationSuite.ts`, `scripts/run-phase55-staging-validation.mjs`, and `infra/staging/approved-service-targets.json`.
- **Runtime Config & Observability:** `src/infrastructure/config/runtimeConfig.ts`, `scripts/validate-staging-env.mjs`, `infra/observability/alert-rules.json`, `src/infrastructure/observability/alertRules.ts`.

### 1.2 Live Cloud Access & Prerequisite State Inspected
- **GitHub Environments (`gh api repos/phaniranjan/exam-portal/environments`):** `total_count: 0` (no `staging` environment configured).
- **GitHub Repository Variables & Secrets (`gh variable list`, `gh secret list`):** `0` variables, `0` secrets.
- **Cloud CLIs Installed in Workspace (`which gcloud supabase k6 psql pg_dump`):** None installed locally (`docker`, `node`, `python3` only).
- **Target Allowlists:**
  - `load-tests/config/approved-targets.json` (`approvedStagingTargets`): `[]`
  - `infra/staging/approved-service-targets.json` (`approvedWorkerTargets` / `approvedTelemetryTargets`): `[]` / `[]`
  - `infra/staging/approved-db-targets.json` (`approvedStagingDbTargets`): `[]`
- **External Owner Approvals:** None available for GCP project/billing/budget, Supabase Pro project/plan/PITR add-on, or GitHub `staging` deployment secrets.
- **Boundary Decision (`Section 2`):** Zero cloud mutations performed (`BLOCKED`). Zero fabricated credentials or mock-substituted cloud claims.

### 1.3 Actionable Engineering Gaps Identified Within Phase 5.6 Scope
1. **Missing Package Script (`Section 6`):** `package.json` lacks `"phase55:staging:validate": "node scripts/run-phase55-staging-validation.mjs"`, referenced directly in the Phase 5.6 operator workflow.
2. **Incomplete `/api/ready` App-to-DB Payload Assertion (`Section 6`):** `stagingVerifier.ts` verifies `readyJson.status === 'ready'`, without explicitly verifying all four readiness check booleans (`checks.databaseReachable === true`, `checks.supabaseConfigured === true`, `checks.serviceRoleConfigured === true`, `checks.studentSessionConfigured === true`).
3. **Unchecked Ancestor (Org/Folder) IAM Policy Evaluation & Readiness Preflight (`Section 7` & `Section 2`):** `gcpIamAudit.ts` only states org/folder inheritance in `scopeBoundary`; it does not yet accept optional inspected `ancestorPolicies` (`organization` / `folder`) with explicit `ancestorAuditStatus: 'INSPECTED_PASS' | 'INSPECTED_FAIL' | 'UNVERIFIED_LIMITATION'`, nor is there an automated non-destructive Phase 5.6 preflight gate (`src/infrastructure/deployment/phase56Preflight.ts`, `scripts/phase56-preflight.mjs`) emitting a redaction-safe `BLOCKED` prerequisite checklist when cloud approvals/allowlists/secrets are missing.

---

## 2. Exact Operator Prerequisite Checklist (To Unblock Live Activation)

1. Approve GCP billing project (`<STAGING_GCP_PROJECT_ID>`), approved non-production region (`asia-south1`), and monthly staging budget ceiling + GCP billing budget alert.
2. Approve dedicated non-production Supabase Pro project in `ap-south-1` (plus PITR add-on when validating PITR), create private storage buckets `exam-source-pdfs` and `exam-ingestion-artifacts`, and create separate DB roles/URIs (`STAGING_MIGRATION_DB_URL` vs `staging-ingestion-database-url`).
3. Approve temporary exception (or schedule S3 storage-credential follow-up) for `staging-supabase-service-role-key` shared with `exam-portal-staging-worker-rt`.
4. Confirm GitHub `staging` environment protection rules, reviewers, and secrets/variables (`STAGING_APP_ORIGIN`, `STAGING_WORKER_URL`, `STAGING_OBSERVABILITY_WEBHOOK_URL`, `STAGING_SUPABASE_URL`, `STAGING_SUPABASE_ANON_KEY`, `STAGING_SUPABASE_SERVICE_ROLE_KEY`, `STAGING_STUDENT_SESSION_SECRET`, `STAGING_MIGRATION_DB_URL`, `STAGING_GEMINI_API_KEY`, `STAGING_GCP_PROJECT_ID`, `STAGING_GCP_WORKLOAD_IDENTITY_PROVIDER`, `STAGING_GCP_SERVICE_ACCOUNT`, `STAGING_SECRET_VER_*`).
5. Register approved non-production endpoints and DB host via reviewed PR in `load-tests/config/approved-targets.json`, `infra/staging/approved-service-targets.json`, and `infra/staging/approved-db-targets.json`.
6. Execute `bash infra/gcp/provision-staging.sh --project-id <STAGING_GCP_PROJECT_ID> --github-repo phaniranjan/exam-portal --region asia-south1 --approved-admin user:<owner-email>`, inspect org/folder ancestor IAM separately if inside a GCP Organization, trigger `.github/workflows/deploy-staging.yml`, and run `npm run phase55:staging:validate`.

---

## 3. TDD Execution Plan (Red -> Green -> Refactor)

1. Write failing tests in `tests/infrastructure/phase56LiveActivationReadiness.test.ts` covering:
   - `package.json` `phase55:staging:validate` script contract;
   - `verifyDeployedStagingEndpoints()` failing closed when `/api/ready` returns `status: 'ready'` with `checks.databaseReachable: false` or missing required check booleans;
   - `auditStagingIamPosture()` distinguishing `ancestorAuditStatus`: `UNVERIFIED_LIMITATION` when org/folder policies are omitted/uninspectable, `INSPECTED_PASS` when clean ancestor policies are provided, and `INSPECTED_FAIL` when inherited org/folder grant introduces unexpected broad access (`allUsers`, `roles/secretmanager.secretAccessor`, `roles/run.admin`, etc.);
   - `evaluatePhase56ActivationReadiness()` returning fail-closed `BLOCKED` status with explicit missing-prerequisite items when GitHub environment / GCP / Supabase / allowlists are empty, refusing production targets, and returning `READY_FOR_ACTIVATION` only when all non-production prerequisites, distinct secrets, and allowlists are satisfied (never exposing raw secret values in its report).
2. Implement the minimal code changes cleanly in `package.json`, `stagingVerifier.ts`, `gcpIamAudit.ts`, `audit-staging-iam.mjs`, `phase56Preflight.ts`, and `scripts/phase56-preflight.mjs`.
3. Create all 10 `docs/phase-5-6/*.md` reports with strict `CI_VALIDATED` vs `BLOCKED` / `NOT_MEASURED` / `NOT_APPROVED` labels and zero leaked credentials.
4. Run full regression gates (`bash -n`, `typecheck`, `lint`, `vitest run`, `test:load:smoke`, `build`, `verify:bundle`, `pytest`, preflight dry check) and open PR targeting `main` (`OPEN`, never auto-merged).
