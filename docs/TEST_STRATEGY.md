# Test Strategy & Quality Assurance — Exam Portal

**Version:** 1.3
**Status:** Draft for Review
**Methodology:** Test-Driven Development (TDD) with Risk-Based Coverage (Web MVP, Question Bank/Mock Generation & Future Multi-Client Readiness)

---

## 1. Testing Philosophy & Risk-Based Coverage

Every domain and application change follows **Red → Green → Refactor** TDD (`TEST-001`):
1. Define measurable acceptance criteria from `PRODUCT_REQUIREMENTS.md` / `SECURITY.md`.
2. Write failing unit or integration tests first.
3. Implement the minimal code required to pass.
4. Run targeted tests, regression checks, TypeScript strict check (`tsc --noEmit`), ESLint, and production build (`next build`).

### Risk-Based Coverage Strategy
Rather than chasing an artificial universal `100%` line-coverage metric across UI boilerplate, testing effort is allocated by **business and security risk**:
- **Exhaustive Coverage Required (Critical Business Rules & Security Boundaries):**
  - Scoring calculations (positive/negative marking, score floor, accuracy, evaluation revision snapshots).
  - Authoritative deadlines & zero-grace-period expiry (`TIME_EXPIRED` auto-submission).
  - Debounced response synchronization, version ordering, and server acknowledgements.
  - Authentication, RBAC, ownership checks on `service_role` operations, and PostgreSQL RLS enforcement.
  - Concurrency-safe, idempotent submission (including simultaneous manual submit vs. background expiry races).
  - Historical paper immutability, exam/class pool isolation, fail-closed mock blueprint generation, and question-version traceability.
- **Targeted / Risk-Based Coverage:** UI component rendering, navigation ergonomics, and non-critical display helpers.

### Current Repository Status (`Phase 1` CI Foundation Established)
Vitest (`npm run test:run`), ESLint (`npm run lint`), TypeScript checks (`npm run typecheck`), production build (`npm run build`), bundle leak verification (`npm run verify:bundle`), and GitHub Actions (`.github/workflows/ci.yml` with PostgreSQL 16 migration/RLS/lock-race checks) are live on `main`. Playwright E2E and Python `pytest` suites remain planned for Phases 2–4.

---

## 2. Test Pyramid & Scope

### 2.1 Unit Tests (`Vitest` — Planned Phase 1)
- **Assessment Domain:** Single-choice MCQ evaluator (MVP 1.0) and future question-type evaluators (`Phase 7+`), positive/negative marking, `0` score floor, zero max-marks guards, section/topic breakdown calculations.
- **Attempt Lifecycle Domain:** State transitions (`CREATED -> IN_PROGRESS -> SUBMITTED -> EVALUATED`), `submission_reason` (`USER_SUBMITTED | TIME_EXPIRED`), exact `now >= expires_at` server UTC boundary (zero grace period), session token conflict checks, evaluation revision creation.
- **Sync, Blueprint & Validation:** Debounced diff batching, version ordering, idempotency key handling, Zod/JSON schema validation, `MathText` KaTeX parsing safety (`trust: false`), blueprint subject/topic/subtopic/difficulty distribution validation (non-hardcoded), fail-closed shortfall errors, within-paper duplicate prevention, and deterministic seeded generation reproducibility.

### 2.2 API, Contract & Integration Tests (`Vitest` + Local/Staging Supabase — Planned Phase 1–2)
- **Guardian Onboarding, Student Auth & Child Privacy APIs (`Phase 2`, `OD-SEC-01`):**
  - Guardian registration/onboarding grants consent for `1..N` children; verifies consent withdrawal immediately blocks child login/exam start (`403`) and revokes active student sessions (`401`).
  - Student `username + PIN` login verifies `Argon2id`/`scrypt` hash in constant time, rejects deactivated/unconsented accounts, enforces per-username + per-IP rate limiting (`429`) and lockout cooldown after repeated failures, and returns zero PINs/hashes/tokens in API responses or logs.
  - Session isolation & opaque-session ownership: student attempts, results, and bookmarks route exclusively via Next.js handlers validating the opaque `auth_sessions` token + `user_id` ownership over `service_role` (never relying on `auth.uid()` RLS for PIN sessions); Student A cannot access Student B's data (`403`), a guardian auth session cannot call student exam start/sync/submit routes (`403`), and Guardian A cannot view, reset PIN for, deactivate, or recover Guardian B's linked child (`403`).
  - Guardian PIN reset replaces hash, clears lockout counter, invalidates all existing student `auth_sessions`, and **preserves** any active attempt's server UTC `expires_at` and `TIME_EXPIRED` rules (`ADR-004`).
  - **OpenAPI & JSON Schema Contract Tests:** Validate HTTP endpoints, auth requirements, endpoint DTOs (independent of DB row models), and error responses against OpenAPI, and validate shared question, response, and extraction payload structures against JSON Schema so Web and future Android/iOS clients stay strictly compatible.
- `POST /api/attempts`: Creates attempt with server-computed `expires_at`; validates `selected_locale` against permitted paper languages (`ADR-009`); blocks unauthenticated callers; handles resume/device/tab takeover (`409`).
- `PATCH /api/attempts/[id]/sync`: Persists changed responses with acknowledgement; enforces `(attempt_id, idempotency_key)` + `request_hash` checks; rejects already-submitted attempts, post-deadline edits (`now >= expires_at`), and stale `active_session_token` (`409`).
- `POST /api/attempts/[id]/submit` & Expiry Worker: Transactionally scores against `question_answer_keys`, writes `attempt_evaluations` (`evaluation_revision = 1`) + per-question `attempt_evaluation_items` (`question_version_id` + `answer_key` revision), verifies retries with matching `(attempt_id, idempotencyKey)` + `request_hash` return the identical result without creating a second evaluation, and verifies reusing the same key with a different payload is rejected (`422` / `409`).
- `GET /api/papers/[id]` & `GET /api/results/[attemptId]`: Verifies `correct_option` and `explanation` are **never** present prior to evaluation and **only** visible to the owning student afterward; verifies approved answer-key edits do **not** auto-mutate historical evaluations and explicit policy-approved re-evaluation preserves revision `1` while adding revision `2`.
- **Historical Bank & Mock Generator APIs (`Phase 3`):**
  - Verifies `draft`, `in_review`, `rejected`, and unreleased `approved` `question_versions` are strictly excluded from student-facing mock generation (`status = 'published'` only), while privileged `ADMIN_PREVIEW` workflows never leak to student endpoints.
  - Verifies strict `exam_id` and `target_class` pool isolation (AISSEE vs. JNVST; Class 6 vs. Class 9) unless explicitly configured.
  - Verifies logical-question (`question_id`) recency avoidance across revised versions, explicit wrong-answer repeat opt-in, and fail-closed bucket shortfall errors without silent constraint relaxation.
  - Verifies option shuffling rules: historical papers never shuffle; shuffled mocks store exact per-attempt displayed `option_id` sequences (`user_attempts.question_option_orders`), score by canonical `option_id` (not position), and reconstruct exact displayed order in Review Mode.
  - Verifies draft generated papers can be discarded/regenerated (new run/version), while `published` or attempt-linked paper versions (and historical papers) are strictly immutable.
  - Verifies question-version provenance & classification snapshots (immutable on `question_versions` regardless of parent `questions` changes) and traceability from `attempt_evaluation_items` back to `question_version_id` and source document/year.

### 2.3 Database & RLS Verification Tests (Planned Phase 1–3)
- Execute queries directly with `anon` and `authenticated` (Student A vs. Student B) JWTs against PostgreSQL:
  - Student A cannot `SELECT`, `INSERT`, or `UPDATE` Student B's `user_attempts`, `attempt_responses`, `attempt_evaluations`, or `attempt_evaluation_items`.
  - Neither `anon` nor `authenticated` student roles can `SELECT`, `INSERT`, or `UPDATE` `question_answer_keys`, `student_credentials`, `auth_sessions`, or unpublished `test_paper_versions`.
  - Guardian A cannot read or mutate Guardian B's `guardian_student_links`, `consent_records`, or `account_recovery_events`.
  - Explicitly test `SELECT`, `INSERT`, `UPDATE`, **and `DELETE`** denials for `anon` (and unprivileged/wrong-owner `authenticated` JWTs where `auth.uid()` is `NULL` or mismatched) on `user_attempts`, `attempt_evaluations`, `bookmarked_questions`, and catalog writes, confirming `auth.uid()` cannot be spoofed or used by opaque student sessions.
  - Verify `service_role` routes explicitly reject unauthorized/cross-tenant callers at the application layer before executing privileged queries.
  - **Four-Eyes & Question-Bank Constraints:** Four-eyes SQL `CHECK` constraint rejects `test_paper_versions` and `question_answer_keys` revisions where `prepared_by = approved_by`; `UNIQUE (paper_version_id, question_id)` blocks duplicate logical questions (even across different versions) in generated papers; scoped `source_documents` checksum index & constraint handle byte-identical uploads without assuming checksum = unique paper.

### 2.4 Python Worker Tests (`pytest` under `ingestion/tests/` — Planned Phase 4)
- Bulk ingestion batch orchestration: full batch success, partial batch failure isolation (`COMPLETED_WITH_FAILURES`), batch cancellation (`CANCELLED`), per-document retries (`next_retry_at`), and `DEAD_LETTER` handling.
- Byte-level checksum handling (`sha256_checksum` reuse/reprocess/metadata-conflict detection) vs. semantic duplicate detection (`text_fingerprint` + `pg_trgm`).
- Failed PDF jobs (`FAILED` / `DEAD_LETTER`) are verified never to become valid extracted drafts directly; manual fallback creates tracked `extracted_questions` (`MANUAL_FALLBACK`) that must pass full validation and four-eyes review.
- Extraction coverage across both digitally generated PDFs and scanned/skewed historical PDFs (OCR + vision path).
- Mocked Gemini responses tested against strict Pydantic/JSON schemas: catching incomplete stems, missing or malformed options, invalid KaTeX math expressions, malformed diagram bounding boxes, and missing/mismatched answer keys.
- Advisory `confidence_score` and AI classification suggestion flagging (verifying low-confidence items are prioritized and high-confidence items still require human review and independent answer-key verification).

### 2.5 End-to-End Tests (`Playwright` — Planned Phase 2–4)
- Critical student journeys:
  1. Sign in → Dashboard → Filter AISSEE Class 6 → Start exam.
  2. Answer math (KaTeX), diagram, and passage questions; mark for review; clear response; navigate via Question Palette.
  3. **Browser refresh & offline recovery:** Disconnect network, select answers (verify UI does not claim "Saved" prior to server acknowledgement), reconnect, reload page, verify synced answers and server deadline restore intact.
  4. **Multi-tab conflict:** Open same attempt in Tab 2, verify conflict notice prevents silent data loss.
  5. **Timer expiry (`TIME_EXPIRED`):** Deadline expires → automatic submission with zero grace period using last synchronized responses → persistent `/results/[attemptId]` view.
- Admin journey: Upload PDF → inspect extracted draft → verify independent answer-key verification & self-approval block → approve as second reviewer → verify visible on student `/dashboard`.
- **Phase 4.2 Content Coverage & Readiness Gates (`[Implemented]`):** Domain unit tests (`src/domain/admin/coverageReadiness.test.ts` covering all 9 readiness gates, historical vs. mock eligibility separation, `UNMEASURED` missing/unattested/duplicate semantics, four-eyes & copyright checks, year gaps, formula-safe CSV), service & API RBAC/CSRF/actor-derivation/no-leak tests (`tests/application/adminCoverageService.test.ts`, `tests/api/adminCoverageRoutes.test.ts`, `tests/api/adminCoverageActorDerivation.test.ts`), Admin UI/boundary tests (`tests/components/adminCoverageClient.test.ts`, `tests/security/serverBoundary.test.ts`), and PostgreSQL 16 integration/trigger/role-check/RLS/rollback checks (`tests/db/migration_023_postgres_integration.sql`, `tests/db/migration_023.test.ts`, `tests/db/migration_024_postgres_integration.sql`, `tests/db/migration_024.test.ts`). See [PHASE_4_2_CONTENT_COVERAGE_READINESS.md](./PHASE_4_2_CONTENT_COVERAGE_READINESS.md).

---

## 3. Non-Functional, Performance & Security Test Targets

### 3.1 Quantitative Performance & Availability SLOs
| Metric | Initial Target (MVP 1.0) | Validation Method |
| :--- | :--- | :--- |
| **Dashboard API Latency** | `p95 < 500 ms` | Planned k6 / load test |
| **First Question Availability** | `p95 < 2 s` | Planned k6 + Playwright Web Vitals |
| **In-Test Question Navigation** | `p95 < 200 ms` (local payload loaded) | Planned Playwright timing assertion |
| **Question Payload Size** | `< 1 MB` compressed (excluding media) | Automated API payload size check |
| **Monthly Availability** | `99.9%` | Synthetic uptime probes |
| **Scheduled Exam Availability** | `99.95%` | Synthetic probes + multi-instance health |
| **Sync Durability** | `0` lost server-acknowledged responses | Fault-injection / network drop E2E |
| **Submission Consistency** | Idempotent & race-free under concurrent retries | Parallel duplicate `POST` + expiry stress test |

### 3.2 Progressive Load Testing Profiles (`k6` Recommended `[OD-TEST-01 Open]` — Phase 5.1 Harness Ready)
- **Profile 1 (Initial Baseline):** `100` concurrent active test-takers (harness & in-process Next.js route simulation implemented in Phase 5.1; live staging DB/HTTP execution pending `OD-ARCH-01`, `OD-TEST-01`, `OD-TEST-02`).
- **Profile 2 (MVP 1.0 Acceptance — Phase 5 Gate):** `500` concurrent active test-takers executing staggered starts, 15s response syncs, and a **simultaneous submission/expiry burst** (reproducible `k6` profile defined in `load-tests/k6/cbt-load-test.js`; gate NOT claimed passed until full staging run executes).
- **Profile 3 (Growth Validation):** `2,000` concurrent sessions (`Phase 9` scope).
- **Profile 4 (Expansion Validation — Phase 9):** `5,000+` concurrent sessions supporting progression toward `100,000` registered students (`Phase 9` scope).

Load scenarios in `load-tests/` enforce strict non-production origin guards (`assertNonProductionTarget`, `evaluateStagingExecutionReadiness`), zero real child PII (`load_s_<runId>_*` synthetic cohort), zero secrets/answer keys in artifacts (`assertLoadArtifactSafe`), guaranteed cancellation/error cleanup with post-cleanup verification (`buildSyntheticCleanupVerificationSql`), and manual bounded CI execution (`.github/workflows/load-test-manual.yml`). See [PHASE_5_1_LOAD_TESTING_READINESS.md](./PHASE_5_1_LOAD_TESTING_READINESS.md) and [PHASE_5_2_LIVE_STAGING_PERFORMANCE_VALIDATION.md](./PHASE_5_2_LIVE_STAGING_PERFORMANCE_VALIDATION.md).

### 3.3 Security, Compatibility & Accessibility Testing
- **Cross-Client Offline & Sync Failure Scenario Matrix (Web Phase 2 & Mobile Phase 9):** Verify network loss during sync, app crash/restart recovery, duplicate sync retries, delayed acks, multi-device/multi-tab `409` conflicts, deadline expiry while offline (`now >= expires_at` submitting last server-acknowledged answers), and submission timeout retries.
- **Security, Resilience & Recovery Checks (`Phase 5.3–5.4`):** Automated checks asserting `correct_option` / `SUPABASE_SERVICE_ROLE_KEY` never appear in Next.js client bundles, mobile binaries (`Phase 9`), or pre-submit API responses; HTTP security headers + CSP + `X-Powered-By` suppression verification; `trust: false` KaTeX/HTML XSS safety (`tests/security/phase53SecurityAndResilience.test.ts` & Chromium `e2e/phase5-3-security-cbt.spec.ts`); secret-redacted logging; `/api/health` + fail-closed `/api/ready` checks; CSRF & bounded JSON (`413`) enforcement; PG16 multi-student RLS isolation (`tests/db/test_phase5_3_rls_and_integrity.sql`); logical `pg_dump`/`pg_restore` parity drills (`scripts/verify-pg-recovery.sh`); and Phase 5.4 runtime env validation, container/deploy contracts, external telemetry/alert evaluation, and checksum-verified migration drills (`tests/infrastructure/`, `tests/db/test_phase5_4_migrations_and_config.sh`), while keeping managed cloud PITR RPO/RTO and live staging deployment explicitly marked `BLOCKED`/`NOT_MEASURED` until cloud infrastructure is provisioned. Other baseline controls include rate-limit (`429`) verification, malicious non-PDF upload rejection, PKCE + Keystore/Keychain token lifecycle tests (`Phase 9`), and verification that remote device revocation blocks further API calls (`401`) without altering attempt deadlines (`now >= expires_at`), `TIME_EXPIRED` auto-submission, or `active_session_token` conflict rules (`409`).
- **Browser & Device Matrix:** Chrome, Firefox, Safari (desktop + iOS), Android Chrome at `360px` mobile, `768px` tablet, and `1280px+` desktop viewports; future Phase 9 testing across Android & iOS physical/emulated devices under low-bandwidth (`3G` / packet loss) profiles.
- **Accessibility:** Automated `axe-core` audit (WCAG 2.1 AA target), keyboard-only navigation through options and palette, screen-reader aria-labels on color-coded Question Palette buttons (`NFR-009`), and future mobile TalkBack/VoiceOver audits (`Phase 9`).

---

## 4. Test Data, Planned CI Quality Gates & Definition of Done

### Test Data & Fixtures
- Deterministic sanitized fixtures derived from the AISSEE Class 6 & Class 9 structure (including KaTeX math, multi-question reading passages, and sample diagrams). Never use production student PII in test environments.

### CI Quality Gates (`.github/workflows/ci.yml`)

**Active Mandatory PR Gates (`Phase 1`):**
1. `npm run typecheck` (`next typegen && tsc --noEmit`)
2. `npm run lint` (ESLint)
3. `npm run test:run` (Vitest unit/domain/boundary suite covering scoring, deadlines, sync, authorization, idempotency)
4. `npm run build` (Next.js production build)
5. `npm run verify:bundle` (Static bundle security scan for `service_role` and answer-key leakage)
6. PostgreSQL 16 migration, RLS, and lock-race integration tests (including apply/rollback/re-apply verification)

**Planned Additional Gates (Phases 2–5):**
- Auth/guardian/student isolation, PIN lockout, and consent-gate integration tests (`Phase 2`)
- Playwright E2E critical student, guardian, & admin flows (`Phase 2–4`)
- Python worker `pytest` & schema validation checks when `/ingestion` changes (`Phase 4`)
- Security & k6/Locust concurrency burst load gates (`Phase 5`)

### Definition of Done (Per Increment)
- Acceptance criteria verified by automated tests written before/with implementation.
- All active CI gates green with zero skipped/relaxed assertions.
- No regressions to existing CBT recovery or scoring flows.
- ADRs/docs updated if architectural boundaries or schemas changed.

---

## 5. Open Decisions

| ID | Topic | Decision Needed |
| :--- | :--- | :--- |
| **OD-TEST-01** | **E2E & Load Tooling** | Confirm Playwright for E2E (active) and **`k6`** (recommended over Locust in `PHASE_5_1_LOAD_TESTING_READINESS.md`) for burst load testing in Phase 5. *(Remains Open pending explicit approval.)* |
| **OD-TEST-02** | **Staging Supabase Strategy** | Hybrid strategy recommended in Phase 5.1: ephemeral local Postgres/Supabase in GitHub Actions for RLS/smoke checks + dedicated non-production staging Supabase project for 100/500-user load validation. *(Remains Open pending explicit approval.)* |
