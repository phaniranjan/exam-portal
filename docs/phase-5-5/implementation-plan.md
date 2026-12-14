# Phase 5.5 — Cloud Staging Activation & Live Validation Implementation Plan

**Branch:** `feat/phase5-5-cloud-staging-live-validation`  
**Base (`main`):** `4f029e82a7d7363efadf49b7c6bb71231d24fb77` (PR #48 — Phase 5.4 merged)  
**Architectural Constraints:** [ADR-001](../decisions/ADR-001-modular-monolith.md), [ADR-008](../decisions/ADR-008-cloud-provider-strategy.md), [ADR-009](../decisions/ADR-009-multilingual-support.md), [ADR-010](../decisions/ADR-010-mobile-client-architecture.md), [ADR-011](../decisions/ADR-011-question-bank-and-mock-generation.md)

---

## 1. Preflight Reconnaissance Findings

1. **Repository Baseline (`main` at `4f029e8`):**
   - Next.js `16.4.2` App Router modular monolith with `/api/health` (including `commitSha` traceability) and fail-closed `/api/ready`, portable multi-stage `Dockerfile` (`NEXT_OUTPUT_MODE=standalone`), `verify:bundle`, and HTTP security headers (`next.config.ts`).
   - Standalone Python 3.12 PDF ingestion worker (`ingestion/Dockerfile`, `ingestion/worker/health.py` binding `PORT`/`INGESTION_HEALTH_PORT=8081` with minimal secret-free `/health` & `/ready`). No duplicate student-facing FastAPI backend (`ADR-001` / `ADR-010`).
   - Checksum-verified, advisory-locked transactional SQL migration runner (`scripts/apply-staging-migrations.sh`, `src/infrastructure/db/migrationSqlValidator.ts`, `infra/staging/approved-db-targets.json`).
   - Manual non-production staging CI/CD workflow (`.github/workflows/deploy-staging.yml`) with WIF authentication, pinned numeric Secret Manager versions, and Cloud Run deploy/rollback commands.
   - Phase 5.2 live staging load orchestrator (`load-tests/lib/liveRunner.ts`, `scripts/run-live-load.mjs`, `.github/workflows/load-test-manual.yml`, `load-tests/config/approved-targets.json`).
2. **Observed Cloud Access & Environment Status:**
   - GitHub Actions repository secrets (`gh secret list`): **0**.
   - GitHub Actions repository variables (`gh variable list`): **0**.
   - GitHub Environments (`gh api .../environments`): **`total_count: 0`** (`staging` not yet created).
   - Cloud CLIs (`gcloud`, `supabase`, `vercel`, `aws`, `flyctl`, `k6`): **none** installed in the workspace environment, and no cloud account IDs, project IDs, or budget approvals are configured.
   - `load-tests/config/approved-targets.json` (`approvedStagingTargets`) and `infra/staging/approved-db-targets.json` (`approvedStagingDbTargets`) are both empty (`[]`).

---

## 2. Scope of Phase 5.5 Engineering & Honesty Boundary

Because cloud accounts, billing approvals, and credentials are unavailable in this session:
- **Zero paid cloud resources** will be provisioned (`NOT_APPROVED` / `BLOCKED`).
- **Zero simulated or local test metrics** will be presented as live cloud staging, managed PITR, or `100`/`500`-VU staging acceptance evidence.
- Phase 5.5 will deliver:
  1. Idempotent least-privilege **GCP staging provisioning automation** (`infra/gcp/provision-staging.sh`, `--dry-run` verified) and declarative resource inventory (`infra/staging/staging-inventory.json`).
  2. Unified **Live Staging Activation & Validation Suite** (`src/infrastructure/deployment/stagingActivationSuite.ts` + CLI `scripts/run-phase55-staging-validation.mjs`) built with strict TDD (`Red -> Green -> Refactor`), verifying Web security/auth/BOLA/answer-key/CSRF/headers, optional ingestion worker health probes, and controlled telemetry alert event delivery against deployed endpoints — while failing closed when `approvedStagingTargets` is empty or protected production hosts are targeted.
  3. Complete, evidence-grounded Phase 5.5 deliverable suite in `docs/phase-5-5/` accurately distinguishing `IMPLEMENTED` / `CI_VALIDATED` engineering readiness from **`BLOCKED` / `NOT_MEASURED` / `NOT_APPROVED`** cloud/pilot gates across `OD-ARCH-01`, `OD-TEST-01`, `OD-TEST-02`, `OD-PRD-01`, `OD-OPS-01`, and `OD-SEC-01`.

---

## 3. Execution Order (Strict TDD)

1. Write failing TDD tests in `tests/infrastructure/phase55StagingActivation.test.ts` covering:
   - `infra/staging/staging-inventory.json` structure and zero-secret rules;
   - `infra/gcp/provision-staging.sh` shell syntax, `--dry-run` idempotency, least-privilege IAM & WIF binding (`environment:staging`), and secret-creation contracts;
   - `runPhase55StagingActivationValidation()` against local loopback test servers (Web headers/ready/CSRF/auth/answer-key/rate-limit checks, worker `/health` & `/ready` minimal payload checks, telemetry test event delivery check, and fail-closed production/unapproved-target rejection).
2. Implement `infra/staging/staging-inventory.json`, `infra/gcp/provision-staging.sh`, `src/infrastructure/deployment/stagingActivationSuite.ts`, and `scripts/run-phase55-staging-validation.mjs`.
3. Produce all 10 `docs/phase-5-5/*.md` deliverables and update `docs/IMPLEMENTATION_ROADMAP.md`.
4. Run full local verification (`typecheck`, `lint`, `vitest`, `test:load:smoke`, `build`, `verify:bundle`, `pytest`, `bash -n`, Playwright HTTP check), open PR targeting `main` (kept `OPEN`), and verify all GitHub Actions CI checks pass on the exact HEAD commit.
