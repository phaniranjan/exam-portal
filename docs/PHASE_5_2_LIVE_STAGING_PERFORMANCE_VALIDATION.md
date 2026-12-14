# Phase 5.2 — Live Staging Performance Validation

> **Status:** Live Staging Validation Orchestration Implemented | **Staging Execution:** `BLOCKED` (awaiting explicit approval/provisioning for `OD-ARCH-01`, `OD-TEST-01`, `OD-TEST-02`, and `OD-PRD-01`)
> **Branch Scope:** Extends Phase 5.1 (`load-tests/`, `scripts/`, `.github/workflows/load-test-manual.yml`) without altering production architecture, student/admin/worker flows, or weakening security/immutability guarantees.

---

## 1. Gap Analysis: Phase 5.1 Readiness vs. Phase 5.2 Requirements

| Area | Phase 5.1 Baseline | Phase 5.2 Implementation | Remaining External Blockers |
| :--- | :--- | :--- | :--- |
| **Target Governance & Run IDs** | `assertNonProductionTarget` & empty `approvedStagingTargets` (`[]`) | Added `validateLoadRunId` (`3-20` lowercase slug keeping `load_s_<runId>_0001` <= `32` PostgreSQL chars), `evaluateStagingExecutionReadiness` (`BLOCKED` fail-closed status), and `buildLoadStageSchedule` (ramp-up / steady / ramp-down / per-request timeouts) in [profiles.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/profiles.ts). | `OD-TEST-02` (`approvedStagingTargets` remains `[]`), `OD-ARCH-01`, `OD-TEST-01`, `OD-PRD-01`. |
| **Synthetic Seed & Teardown** | `buildSyntheticSeedSql` seeded `exams`, `test_papers`, `profiles`, `user_roles`, `guardian_student_links`, `consent_records`, and placeholder `student_credentials` PIN hash. | Added real verifiable Argon2id hash (`DEFAULT_SYNTHETIC_PIN_ARGON2ID_HASH` for `482915`), always seeds `subjects` & `exam_sections`, supports `includeQuestionBank: true` (`passages`, `questions`, published `SEED_IMPORT` `question_versions`, `question_answer_keys`, `test_paper_questions`), and adds `buildSyntheticCleanupVerificationSql` + `evaluateCleanupVerification` in [fixtures.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/fixtures.ts). | Live staging DB write-heavy tests must target a resettable/ephemeral staging DB (`attempt_evaluations`, `question_versions`, `question_answer_keys`, `student_practice_sessions` retain production `BEFORE DELETE` immutability triggers). |
| **Scenarios A–E Coverage** | Missing `/api/student/mocks/[paperId]`, `resume` order parity check, `marked_for_review`, post-submit `/api/student/results/[attemptId]`, `/api/student/practice-sessions/[sessionId]`, `/api/student/analytics/unified`, and sync conflict retry accounting (`syncRetriesTotal = 0`). | Completed all Scenario A–E steps across [scenarios.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/smokeRunner.ts), [smokeRunner.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/smokeRunner.ts), and [cbt-load-test.js](file:///home/phaniranjan/projects/exam-portal/load-tests/k6/cbt-load-test.js), including pre-submit answer-key non-leak assertions and bounded sync retry recovery. | `inTestNavigationP95Ms` remains `UNMEASURED` at API/k6 layer (requires Playwright/browser timing). |
| **Live Orchestration & Cancellation** | Preflight script only (`scripts/run-load-smoke.mjs`, `Live Load Execution: false`). | Added [liveRunner.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/liveRunner.ts) and [run-live-load.mjs](file:///home/phaniranjan/projects/exam-portal/scripts/run-live-load.mjs) with `seed -> run -> pgTelemetry -> cleanup -> verifyCleanup` guarantees (even on `AbortSignal` abort/failure) and redacted JSON/Markdown outputs. | No provisioned live staging target yet (`OD-TEST-02`). |
| **Telemetry & PG Probes** | Latency percentiles + basic PG probes; no `BLOCKED` state, HTTP status distribution, RPS, timeouts, or >2s query probe. | Added `BLOCKED` outcome, `httpStatusCounts`, `requestsPerSecond`, `timeoutCount`, `authFailureCount`, `syncRetriesTotal`, cancellation/cleanup flags, operator metadata in [telemetry.ts](file:///home/phaniranjan/projects/exam-portal/load-tests/lib/telemetry.ts), and >2s active query / practice duplicate / active session probes in [pg_telemetry_probes.sql](file:///home/phaniranjan/projects/exam-portal/load-tests/sql/pg_telemetry_probes.sql). | Live staging `pg_stat_statements` requires cloud DB extension configuration. |
| **CI Manual Workflow** | Preflight-only `workflow_dispatch` without `run_id`, cleanup verification, or PG probe step. | Updated [.github/workflows/load-test-manual.yml](file:///home/phaniranjan/projects/exam-portal/.github/workflows/load-test-manual.yml) with `run_id`, live readiness/validation runner, optional PG telemetry execution, and `if: always()` cleanup + redacted artifact upload. | Live CI run against remote staging awaits `STAGING_LOAD_DB_URL` and approved staging origin (`OD-TEST-02`). |

---

## 2. Profiles, Open Decisions & Fail-Closed Staging Gate

- **Active Profiles Supported:**
  - `smoke`: `10` VUs (`8` CBT + `2` Practice)
  - `baseline_100`: `100` VUs (`90` CBT + `10` Practice)
  - `mvp_acceptance_500`: `500` VUs (`450` CBT + `50` Practice) — manual execution only; never auto-triggered in PR CI.
  - `growth_2000` / `expansion_5000`: remain reserved for future Phase 9 work and blocked from Phase 5.2 execution.
- **Unresolved Decisions Kept Open:**
  - `OD-ARCH-01`: Cloud provider & PgBouncer/pooling strategy (`Open`)
  - `OD-TEST-01`: Formal load testing tool selection (`k6` recommended, `Open`)
  - `OD-TEST-02`: Provisioned non-production staging target (`approvedStagingTargets: []`, `Open`)
  - `OD-PRD-01`: DPDP parental consent / legal sign-off (`Open`)
- **Fail-Closed Guarantee:** Running `runLiveLoadValidation` or `scripts/run-live-load.mjs` against `targetEnv=staging` currently halts **before seeding or HTTP traffic** and writes a redacted artifact recording `overallStatus: "BLOCKED"` alongside explicit blocker IDs. Production targets are rejected unconditionally.

---

## 3. Isolated Synthetic Data Lifecycle & PostgreSQL Immutability Boundaries

- Every synthetic run occupies a disjoint namespace:
  - Student usernames: `load_s_<run_id>_0001` .. `load_s_<run_id>_<NNNN>` (`<= 32` chars, compliant with `student_credentials`).
  - UUID namespace: deterministic `d5<sha256(runId)[0..5]>-0000-4000-...` ranges.
- **Argon2id Compatibility:** `buildSyntheticSeedSql` defaults `student_credentials.pin_hash` to `DEFAULT_SYNTHETIC_PIN_ARGON2ID_HASH` (matching `src/infrastructure/auth/pinHasher.ts` for `482915`), enabling authentic `POST /api/auth/student/login` authentication during live HTTP runs.
- **Production Immutability Preservation:** PostgreSQL migrations `002`, `010`, `014`, and `020` enforce `BEFORE DELETE` triggers on `attempt_evaluations`, `attempt_evaluation_items`, `question_versions`, `question_answer_keys`, and `student_practice_sessions`. Phase 5.2 **does not weaken those triggers**.
  - Mutable synthetic rows (`auth_sessions`, un-evaluated `user_attempts`, `student_credentials`, `consent_records`, `guardian_student_links`, `user_roles`, `test_papers`, `exam_sections`, `subjects`, `exams`, `profiles`) are deleted cleanly by `buildSyntheticCleanupSql(manifest)`.
  - `buildSyntheticCleanupVerificationSql(manifest)` reports both remaining mutable counts and remaining immutable assessment rows (`immutable_attempt_evaluations`, `immutable_practice_sessions`, `immutable_question_versions`).
  - Therefore, write-heavy live staging runs must target an **ephemeral or snapshot-restorable non-production staging database**; `evaluateCleanupVerification` marks runs dirty (`verifiedClean: false`) whenever non-zero residual records remain.

---

## 4. Measured Local Verification & Blocked Staging Status

| Check / Environment | Result | Notes |
| :--- | :--- | :--- |
| **Genuine TCP HTTP Smoke (`liveStagingRunner.test.ts`)** | `PASS` (local HTTP server + in-memory services) | Verified Scenarios A–E over real `fetch` + TCP loopback with Cookie jars, sync 409 retry recovery, resume order parity, `marked_for_review`, post-submit results, PG hook, cleanup verification, cancellation cleanup, and redaction. |
| **100-VU Concurrent In-Process Baseline (`loadHarnessSimulation.test.ts`)** | `PARTIAL_UNMEASURED` (route SLOs `PASS`; UI nav `UNMEASURED`) | `90` CBT + `10` Practice (`100` total), `270/270` acked syncs, `0` loss, `0` duplicate attempts/evaluations, `90` post-submit results verified. |
| **Staging 100-VU Baseline & 500-VU MVP Acceptance** | **`BLOCKED`** | Pending `OD-ARCH-01`, `OD-TEST-01`, `OD-TEST-02` (`approvedStagingTargets: []`), and `OD-PRD-01`. Infrastructure latency under real PgBouncer/CDN/WAF remains **`UNMEASURED`**. |

---

## 5. Operator Runbook (Once Open Decisions Are Approved)

1. Provision an isolated, resettable non-production staging deployment and PgBouncer/PostgreSQL instance (`OD-ARCH-01`, `OD-TEST-02`).
2. Add the approved staging origin explicitly to `load-tests/config/approved-targets.json` via reviewed PR.
3. Configure `STAGING_LOAD_DB_URL` in GitHub Actions workflow secrets (never in PR workflows).
4. Execute `smoke` (10 VUs) -> `baseline_100` (100 VUs) -> `mvp_acceptance_500` (500 VUs) manually via **Manual Load Test (Non-Production Only)** (`workflow_dispatch`) with unique `run_id`, confirming `cleanupVerified: true`, `duplicateActiveAttempts: 0`, `duplicateEvaluations: 0`, and staging database reset/snapshot restore after immutable runs.
