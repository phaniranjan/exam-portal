# Phase 5.2 — Live Staging Performance Validation & Remediation

> **Status:** Production-Grade Live Load Orchestration Implemented | **Live Staging Execution:** `BLOCKED` (awaiting explicit approval/provisioning for `OD-ARCH-01`, `OD-TEST-01`, `OD-TEST-02`, and `OD-PRD-01`)
> **Branch Scope:** `feat/phase5-2-live-staging-validation` extends Phase 5.1 (`load-tests/`, `scripts/`, `.github/workflows/load-test-manual.yml`) without altering production application behavior or weakening RLS/immutability triggers.

---

## 1. Gap Analysis & PR #46 Remediation Architecture

| Capability | Phase 5.1 / Initial 5.2 | PR #46 Remediation State |
| :--- | :--- | :--- |
| **Executable CLI & Adapters** | `scripts/run-live-load.mjs` exited `0` without wiring live orchestration. | [run-live-load.mjs](file:///home/phaniranjan/projects/exam-portal/scripts/run-live-load.mjs) loads TypeScript orchestration directly via `jiti`, wires real `fetch()` HTTP execution and `createPsqlDatabaseAdapter` ([adapters.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/adapters.ts)), honours requested VUs/duration/target/mode, handles `SIGINT`/`SIGTERM` cancellation cleanup, and exits non-zero on `BLOCKED`, `NOT_EXECUTED`, `FAIL`, `CANCELLED`, or `CLEANUP_FAILED`. |
| **Mandatory Staging Lifecycle** | Hooks were optional even when targeting staging. | [liveRunner.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/liveRunner.ts) requires verified DB isolation, confirmed synthetic seed manifest (`PartialSeedFailureError` support), live HTTP execution, PG telemetry collection, `finally`-based cleanup, and independent verification whenever `targetEnv === 'staging'` or `requireFullLifecycle` is enabled. |
| **20-Table Synthetic Cleanup Audit** | Audited 9 table counts and could conflate `BLOCKED` cleanup states. | [fixtures.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/fixtures.ts) audits **all 20 seeded/execution tables** (`profiles`, `user_roles`, `student_credentials`, `auth_sessions`, `consent_records`, `guardian_student_links`, `exams`, `subjects`, `exam_sections`, `test_papers`, `passages`, `questions`, `question_versions`, `question_answer_keys`, `test_paper_questions`, `user_attempts`, `attempt_evaluations`, `attempt_evaluation_items`, `student_practice_sessions`, `student_practice_session_items`) and classifies cleanup strictly as `NOT_REQUIRED`, `VERIFIED`, `FAILED`, or `REQUIRES_DB_RESET` without weakening immutability triggers. |
| **DB Ownership, Lock & Isolation Safety** | Transaction-level lock only during full seed. | [adapters.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/adapters.ts) verifies non-production DB host/database names (`verifyDatabaseIsolation`), holds a persistent PostgreSQL session advisory lock (`pg_try_advisory_lock`) across the entire lifecycle (`acquireRunOwnershipLock` -> `finally release()`), pairs with target-scoped workflow concurrency (`manual-load-test-${{ inputs.target_env }}`), and rejects `P0409` collisions without cleaning colliding runs. |
| **End-to-End PostgreSQL Telemetry** | `pg_telemetry_probes.sql` existed as static SQL only. | `createPsqlDatabaseAdapter.collectPgTelemetry()` queries live PG activity, `>2s` long queries, lock waits, pool backends, rollbacks/deadlocks, duplicate active attempts/evaluations/practice sessions, active `auth_sessions`, and reports missing `pg_stat_statements` cleanly as `UNMEASURED`. |
| **Outcome & Environment Reporting** | Partial report states and `cleanupVerified: true` on `BLOCKED`. | [telemetry.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/telemetry.ts) distinguishes `BLOCKED`, `NOT_EXECUTED`, `PASS`, `FAIL`, `CANCELLED`, `CLEANUP_FAILED`, and `PARTIAL_UNMEASURED`; labels `environmentModeLabel` explicitly (`in_process_simulation`, `local_http`, `ci_ephemeral_http`, `live_staging_http`); and keeps `inTestQuestionNavigation` `UNMEASURED` without real browser instrumentation. |

---

## 2. Profiles, Open Decisions & Fail-Closed Staging Gate

- **Active Profiles Supported:**
  - `smoke`: `10` VUs (`8` CBT + `2` Practice)
  - `baseline_100`: `100` VUs (`90` CBT + `10` Practice)
  - `mvp_acceptance_500`: `500` VUs (`450` CBT + `50` Practice) — manual execution only; never auto-triggered in PR CI.
  - `growth_2000` / `expansion_5000`: remain reserved for Phase 9 scaling and are blocked in Phase 5.2.
- **Unresolved Decisions Preserved as `Open`:**
  - `OD-ARCH-01`: Cloud provider & pooling strategy (`Open`)
  - `OD-TEST-01`: Load testing tooling formal sign-off (`k6` recommended, `Open`)
  - `OD-TEST-02`: Provisioned non-production staging target (`approvedStagingTargets: []`, `Open`)
  - `OD-PRD-01`: DPDP parental consent / legal sign-off (`Open`)
- **Blocked Behavior:** Targeting `staging` currently halts before DB connection verification, synthetic seeding, or HTTP traffic, emits redacted artifacts marked `overallStatus: "BLOCKED"` and `cleanupStatus: "NOT_REQUIRED"`, and exits non-zero (`1`) in [run-live-load.mjs](file:///home/phaniranjan/projects/exam-portal/scripts/run-live-load.mjs).

---

## 3. Isolated Synthetic Data Lifecycle & PostgreSQL Immutability Boundaries

- **Namespace Isolation:** Every run uses unique `load_s_<runId>_*` student usernames (`runId` 3–20 lowercase `[a-z0-9_-]`) and deterministic `d5<sha256(runId)[0..5]>-0000-4000-...` UUIDs.
- **Argon2id Seed Fidelity:** `buildSyntheticSeedSql` uses `DEFAULT_SYNTHETIC_PIN_ARGON2ID_HASH` (`482915`, matching `src/infrastructure/auth/pinHasher.ts`) alongside `subjects`, `exam_sections`, and optional full exam-bank seeding (`includeQuestionBank: true`).
- **PostgreSQL Immutability & Ephemeral Staging Requirement:**
  - Production migrations `002`, `010`, `014`, and `020` enforce `BEFORE DELETE` triggers on `question_versions`, `question_answer_keys`, `attempt_evaluations`, `attempt_evaluation_items`, and `student_practice_sessions`.
  - Cleanup deletes all deletable synthetic PII, credential, session, consent, role, and unused catalog records within an ownership-verified transaction without disabling triggers.
  - Residual checks across all 20 tables mark any residual PII/credential/session rows as **`FAILED`** (driving `CLEANUP_FAILED`), whereas immutable assessment history leftover after completed live submissions classifies explicitly as **`REQUIRES_DB_RESET`** — requiring snapshot restore or ephemeral staging DB reset after staging runs.

---

## 4. Separation of Simulated, Local/PG16, and Blocked Staging Evidence

| Surface | Status | What Is Verified | What Remains Unmeasured / Blocked |
| :--- | :--- | :--- | :--- |
| **In-Process Next.js Route Simulation** | `PARTIAL_UNMEASURED` (route SLOs `PASS`; UI nav `UNMEASURED`) | `100`-VU (`90` CBT + `10` Practice) concurrent route execution in `tests/integration/loadHarnessSimulation.test.ts` (`270/270` acked syncs, `0` loss, `0` duplicates). | Real PgBouncer, reverse proxy, network RTT, browser navigation (`p95 < 200ms` UI nav). |
| **Local TCP HTTP & Adapter Failure Suite** | `PASS` (local HTTP + mocked PG adapter failures) | Genuine TCP `fetch` over loopback (`tests/load/liveStagingRunner.test.ts`), sync retry recovery, resume order parity, `BLOCKED` zero-DB/zero-HTTP invariant, partial seed cleanup, cancellation (`CANCELLED`), cleanup leak (`CLEANUP_FAILED`), immutable residual (`REQUIRES_DB_RESET`), DB isolation/error handling, `P0409` collision, missing `pg_stat_statements`, and CLI exit contracts. | Live remote staging latency & real cloud connection-pool saturation. |
| **PostgreSQL 16 Integration (`ci-postgres-integration.sh`)** | Verified in CI PR Validation | Actual `buildSyntheticSeedSql()` / `buildSyntheticCleanupSql()`, `pg_advisory_xact_lock`, `P0409` concurrency, 20-table zero-residual verification, rollback-isolated full bank constraint verification, and live `pg_telemetry_probes.sql`. | `pg_stat_statements` not preloaded on bare CI `postgres:16` (`UNMEASURED`). |
| **Live Staging 100-VU & 500-VU Acceptance** | **`BLOCKED`** | Workflow & runner fail closed (`OD-ARCH-01`, `OD-TEST-01`, `OD-TEST-02`, `OD-PRD-01`). | Must execute manually only after approved staging target & `STAGING_LOAD_DB_URL` are configured. |

---

## 5. Operator Runbook (Once Open Decisions Are Approved)

1. Provision an isolated, resettable non-production staging deployment and dedicated staging PostgreSQL instance (`OD-ARCH-01`, `OD-TEST-02`).
2. Register the approved staging origin in [approved-targets.json](file:///home/phaniranjan/projects/exam-portal/load-tests/config/approved-targets.json) via reviewed PR.
3. Configure repository secret `STAGING_LOAD_DB_URL` for GitHub Actions `workflow_dispatch`.
4. Trigger **Manual Load Test (Non-Production Only)** (`smoke` -> `baseline_100` -> `mvp_acceptance_500`) with a fresh `run_id`, inspecting the uploaded redacted JSON/Markdown artifacts for `PASS` / `PARTIAL_UNMEASURED`, `0` database integrity anomalies, and clean teardown (`VERIFIED` or ephemeral snapshot reset for `REQUIRES_DB_RESET`).
