# Implementation Roadmap — Exam Portal

**Version:** 1.3
**Status:** Draft for Review
**Strategy:** Incremental 9-Phase Delivery (Preserving Existing Working Baseline; Mobile Deferred to Phase 9)

---

## 1. Roadmap Overview

```mermaid
flowchart LR
    P1["Phase 1: Foundation, Security & CI"] --> P2["Phase 2: Student Portal & Durable CBT"]
    P2 --> P3["Phase 3: Admin Portal & Question Bank"]
    P3 --> P4["Phase 4: Python/Gemini PDF Ingestion"]
    P4 --> P5["Phase 5: Pilot, Perf & Security Validation"]
    P5 --> P6["Phase 6: Production Launch (MVP 1.0)"]
    P6 --> P7["Phase 7: JNVST & New Question Types"]
    P7 --> P8["Phase 8: OMR & Handwriting Eval"]
    P8 --> P9["Phase 9: Scaling & Ecosystem"]
```

### MVP 1.0 Scope Distinction
- **Student-Facing MVP (`Phases 1–2`):** Responsive web application only (student authentication, `/dashboard` paper discovery, single-choice MCQ exam & practice modes, durable CBT with server-authoritative timing `TIME_EXPIRED`, diagram support, and persistent `/results/[attemptId]`). Android and iOS applications are **explicitly excluded from MVP 1.0**.
- **Operational MVP Prerequisites (`Phases 3–4`):** Admin portal, immutable question/paper versioning, evaluation revision history, and Python/Gemini PDF ingestion with mandatory human review and four-eyes approval—required to populate and operate MVP 1.0 cleanly prior to `Phases 5–6` validation and launch.

---

## 2. Phase Details

### Phase 1 — Foundation, Architecture, Security & CI *(Complete)*
- **Objective:** Stabilize the existing MVP baseline, eliminate answer-key and RLS vulnerabilities, extract testable domain logic, and establish mandatory CI gates.
- **Dependencies:** Approved design documentation & ADRs.
- **Delivered Baseline (`PRs #5–#11`, Merged to `main`):**
  - `lib/supabaseServer.ts` (`service_role` server client guarded against browser import via `server-only` + runtime check and gated behind app-layer auth/RBAC/ownership checks) + strict `PublicQuestion` DTO projection (`PUBLIC_QUESTION_COLUMNS`, `SEC-001`).
  - PostgreSQL migrations `002`–`004`: separated `question_answer_keys` with single-current-key commit enforcement, `attempt_evaluations` / `attempt_evaluation_items` revision history, transactional lock-guarded `start`/`sync`/`submit` RPCs (`003`), and Stage B privilege lockdown (`004`) enforcing column-level `questions` reads and revoking direct client `user_attempts` mutations.
  - Pure TDD domain modules (`src/domain/assessment/`, `src/domain/attempts/`) with exhaustive Vitest coverage on scoring, deadlines (`now >= expires_at`), sync validation, and idempotency.
  - Authenticated lifecycle APIs (`POST /api/attempts`, `PATCH /api/attempts/[attemptId]/sync`, `POST /api/attempts/[attemptId]/submit`), wired `TestExamClient` sync/submit flow, and fixed seed/mock discrepancies.
  - GitHub Actions CI pipeline (`.github/workflows/ci.yml`) running `typecheck`, `lint`, `vitest run`, `next build`, bundle security scan (`npm run verify:bundle`), and PostgreSQL 16 migration/RLS/lock-race integration tests.
- **Exit Criteria:** Met — zero answer-key leaks in client bundles/props; domain, API, and PostgreSQL integration tests green on `main`.

### Phase 2 — Guardian/Student Auth, Student Portal & Durable CBT (Student-Facing MVP)
- **Objective:** Deliver the complete student-facing AISSEE Class 6 & Class 9 single-choice MCQ experience along with child-safe guardian onboarding and `username + PIN` student login (`OD-SEC-01`).
- **Dependencies:** Phase 1 complete (`PR #11` merged); `OD-SEC-01` recorded in `ADR-003`, `SECURITY.md`, and `DATABASE_DESIGN.md`.
- **Deliverables:**
  - **Phase 2.1 (`Implemented in Foundation`):** Migration `005` (`profiles`, `user_roles`, `guardian_student_links`, `consent_records`, `student_credentials`, `auth_sessions`, `account_recovery_events` with server-only privileges) + pure TypeScript `src/domain/identity/` domain (`relationships`, `consent`, `credentials`, `sessions`) and PostgreSQL integration tests.
  - **Phase 2.2+ (`Planned`):**
    - **Guardian Onboarding & Student `Username + PIN` Auth (`FR-003`, `OD-SEC-01`):**
      - Verified-email guardian registration & login (Supabase Auth integration), Argon2id/scrypt PIN hashing infrastructure, cookie/session middleware, multi-child provisioning APIs/UI, rate limiting, and PIN reset/recovery/erasure handlers.
      - Student `username + PIN` login UI & endpoints issuing independent, opaque, short-lived, revocable server-managed sessions (`auth_sessions` + `HTTP-only` cookies; `auth.uid()` is `NULL`, so student attempts/results/bookmarks are accessed via Next.js backend APIs enforcing opaque-session + `user_id` ownership checks over `service_role`; guardian sessions are strictly blocked from taking student exams).
      - Guardian controls: provisional `consent_records` capture/withdrawal (noting email verification proves email-possession only—public student onboarding remains disabled until `OD-PRD-01` statutory DPDP consent is resolved), account recovery, PIN reset (immediately revoking active student sessions without altering live exam deadlines), child deactivation, and verified DPDP right-to-erasure workflows.
  - `/dashboard` exam & paper catalog (`FR-001`) with Practice vs. Exam mode (`FR-002`) and Question Bookmarks (`FR-004`).
  - Background expiry auto-submit sweep worker (`FR-012`) calling `TIME_EXPIRED` finalization on abandoned `IN_PROGRESS` attempts (`now >= expires_at`).
  - Diagram rendering (`diagram_url`) in `components/exam/QuestionCard.tsx` and KaTeX `trust: false` hardening (`SEC-010`).
  - Persistent `/results/[attemptId]` reading `attempt_evaluations` with subject/topic breakdown and historical attempt comparison (`FR-014`, `FR-015`).
- **Performance Gate:** Dashboard API p95 `< 500 ms`; First question p95 `< 2 s`; paper payload `< 1 MB` compressed.
- **Exit Criteria:** Planned Playwright E2E and API/DB security tests pass for guardian onboarding/consent → student `username + PIN` login → lockout/PIN reset/session isolation → start → refresh recovery → deadline expiry (`TIME_EXPIRED`) → persistent `/results/[attemptId]`.

### Phase 3 — Admin Portal, Central Question Bank & Blueprint Mock Generator *(3.0–3.1 Implemented)*
- **Objective:** Empower content managers and reviewers to manage exams, topic/subtopic taxonomy, immutable historical papers, the central reusable question bank, and blueprint-driven mock generation without developer intervention.
- **Dependencies:** Phase 2 complete; RBAC (`user_roles`), `mock_test_blueprints`, and versioning migrations applied.
- **Deliverables:**
  - RBAC-protected `(admin)/admin/*` workspace (`SEC-003`).
  - Exam, class, subject, and section taxonomy management (`FR-016`, `010`).
  - Immutable `question_versions`, approved `question_answer_keys` revisions (`011`), historical paper catalog & provenance (`012`), and Phase 3.0 PDF ingestion pipeline (`013`).
  - Phase 3.1 central reusable question bank mock engine (`014`): `mock_test_blueprints`, `generated_paper_runs`, `test_paper_questions` pinning exact `question_version_id`s with `UNIQUE (paper_id, question_id)`, exam/class pool isolation, fail-closed shortfall diagnostics, four-eyes review/publish on `GENERATED_MOCK` papers, and immutable attempt-level `question_order` + `question_option_orders` persistence (`ADR-011`).
  - `admin_audit_logs` tracking all administrative mutations (`SEC-009`).
- **Exit Criteria:** Four-eyes constraint verified by integration tests (`preparer !== reviewer`); historical & generated versions immutable once published/started; generator fails closed on insufficient eligible questions; re-evaluation preserves original scores.

### Phase 4 — Bulk 20-Year Python/Gemini PDF Ingestion, Quality Review & Coverage Readiness *(4.1–4.2 Software Implemented; Multi-Year Archive Ingestion Pending)*
- **Objective:** Digitize ~20 years of historical AISSEE/JNVST papers across digital and scanned PDFs accurately with AI assistance, advisory classification/confidence signals, mandatory human verification, and auditable readiness tracking.
- **Dependencies:** Phase 3 Question Bank & Object Storage ready; durable queue (`OD-ARCH-02`) selected.
- **Deliverables:**
  - Standalone Python worker (`/ingestion`) using `pdf2image`, `google-genai`, and Pydantic/JSON Schema validation + `pytest` suite (`Phase 4.1.1` hardened).
  - Single & bulk PDF batch upload (`ingestion_batches`, `ingestion_jobs`) with SHA-256 duplicate PDF detection, digital & scanned/OCR page processing, per-document retries/partial-batch failure isolation, and copyright verification metadata (`FR-017`, `FR-020`, `SEC-008`).
  - Diagram cropping, shared passage linking, LaTeX math formatting, AI-assisted classification suggestions (`subject`, `topic`, `subtopic`, `difficulty`), near-duplicate detection (`text_fingerprint`), advisory `confidence_score` signals, and bounding-box/page provenance capture.
  - Extraction quality dashboard, prioritized review queues, manual fallback correction workflow for degraded/failed scans, and side-by-side PDF review UI (`FR-018`) requiring independent answer-key verification and four-eyes approval before promoting drafts to `question_versions` (`Phase 4.1.2`, `022`).
  - **Phase 4.2 Content Coverage & Readiness (`[Implemented]`):** Exam/class/year/paper coverage matrix, `MEASURED | UNMEASURED | PENDING_REVIEW | BLOCKED` metrics, 9-gate readiness engine separating historical playback from mock-generation eligibility, verified `expected_question_count` with source-PDF comparison attestation (`023`/`024`), DB-side `user_roles` checks, four-eyes classification verification, CSV export, and `/admin/coverage` drill-down console (`docs/PHASE_4_2_CONTENT_COVERAGE_READINESS.md`).
- **Exit Criteria:** Multi-year sample AISSEE Class 6 & 9 PDFs (digital & scanned) bulk-ingested, partial batch failures isolated, answers & classifications independently verified against source PDFs, approved by a second reviewer, verified `READY` in `/admin/coverage`, and playable as both historical papers and generated mocks.

### Phase 5 — Pilot, Performance, Security & Infrastructure Validation *(5.1 Readiness Implemented; 500-User Staging Gate Pending)*
- **Objective:** Validate scalability, security, reliability, and child-privacy compliance under realistic load before public launch.
- **Dependencies:** Phases 1–4 complete; cloud hosting provider selected (`OD-ARCH-01`, `ADR-008`); load/staging strategy approved (`OD-TEST-01`, `OD-TEST-02`); legal/privacy sign-off initiated (`OD-PRD-01`).
- **Deliverables:**
  - **Phase 5.1 Load-Testing Readiness (`[Implemented]`):** Load profile/safety framework (`load-tests/lib/`), reusable synthetic `load_s_*` fixtures, `k6` runner covering CBT Scenarios A–E (`100` & `500` VU profiles), PostgreSQL telemetry probes (`load-tests/sql/pg_telemetry_probes.sql`), manual bounded CI workflow (`.github/workflows/load-test-manual.yml`), deterministic 100-student in-process Next.js route simulation, and readiness report (`docs/PHASE_5_1_LOAD_TESTING_READINESS.md`).
  - **Phase 5.2 Live Staging Validation Framework (`[Implemented — Staging Execution Blocked on Open Decisions]`):** Added live HTTP orchestration (`load-tests/lib/liveRunner.ts`, `scripts/run-live-load.mjs`), fail-closed `BLOCKED` staging gates when `approvedStagingTargets` is empty, complete Scenarios A–E sync retry/resume/`marked_for_review`/results checks, verifiable Argon2id + full exam-bank seeding, post-cleanup verification SQL, and cancellation cleanup guarantees (`docs/PHASE_5_2_LIVE_STAGING_PERFORMANCE_VALIDATION.md`).
  - **Phase 5.3 Production Readiness, Security & Resilience Validation (`[Engineering Validation Implemented — Closed Pilot NOT Authorized]`):** Added HTTP security headers (`next.config.ts`), KaTeX `trust: false` hardening (`components/exam/MathText.tsx`), legacy `/api/submit-test` CSRF/bounded-JSON/no-store hardening, centralized secret-redacted error logging (`lib/safeLogging.ts`) and bounded observability counters (`lib/operationalObservability.ts`), `/api/health` & fail-closed `/api/ready` probes, real multi-student PostgreSQL 16 RLS isolation tests (`tests/db/test_phase5_3_rls_and_integrity.sql`), logical dump/restore parity & RLS verification (`scripts/verify-pg-recovery.sh`), Playwright browser security/a11y checks (`e2e/phase5-3-security-cbt.spec.ts`), and backup/observability runbooks (`docs/PHASE_5_3_PRODUCTION_READINESS_SECURITY.md`, `docs/BACKUP_RECOVERY_RUNBOOK.md`, `docs/OBSERVABILITY_AND_INCIDENT_RUNBOOK.md`).
  - **Phase 5.4 Infrastructure Provisioning, Deployment & Operational Readiness (`[Engineering & CI Validated — Cloud Staging BLOCKED / NOT_PROVISIONED]`):** Added architecture & provider cost analysis (`docs/PHASE_5_4_INFRASTRUCTURE_ARCHITECTURE_DECISION.md`), fail-closed runtime config validation (`src/infrastructure/config/runtimeConfig.ts`, `scripts/validate-staging-env.mjs`, `.env.staging.example`), portable OCI containers (`Dockerfile`, `ingestion/Dockerfile`, `infra/staging/docker-compose.staging.yml`), ingestion worker `/health` + `/ready` HTTP probe (`ingestion/worker/health.py`), external webhook telemetry export & alert rules (`infra/observability/alert-rules.json`), checksum-verified SQL migration runner (`scripts/apply-staging-migrations.sh`), manual staging deployment & rollback workflow (`.github/workflows/deploy-staging.yml`, `scripts/verify-deployed-staging.mjs`), and operational runbooks/completion report (`docs/PHASE_5_4_COMPLETION_REPORT.md`). Cloud provisioning, live deploy, managed PITR timing, and 100/500-VU staging runs remain `BLOCKED` pending `OD-ARCH-01`, `OD-TEST-02`, `OD-OPS-01`, and `OD-PRD-01`.
  - **Phase 5.5 Cloud Staging Activation & Live Validation (`[Automation IMPLEMENTED / CI_VALIDATED — Live Cloud BLOCKED]`):** Added idempotent least-privilege GCP provisioning script (`infra/gcp/provision-staging.sh`, `--dry-run` verified), declarative resource inventory (`infra/staging/staging-inventory.json`), unified staging activation suite (`src/infrastructure/deployment/stagingActivationSuite.ts`, `scripts/run-phase55-staging-validation.mjs`), and 10 gate/validation reports under `docs/phase-5-5/`.
  - **Phase 5.6 Live Cloud Staging Activation & Deployment (`[Engineering readiness complete; live activation blocked]`):** Completed Phase 5.6 gap assessment, wired `npm run phase55:staging:validate` and `npm run phase56:preflight` (`src/infrastructure/deployment/phase56Preflight.ts`, `scripts/phase56-preflight.mjs`), enforced `/api/ready` `databaseReachable === true` verification (`stagingVerifier.ts`), extended IAM auditing with optional `ancestorPolicies` (`INSPECTED_PASS | INSPECTED_FAIL | UNVERIFIED_LIMITATION`, `gcpIamAudit.ts`), documented recalculated staging cost guardrails & worker `service_role` limitation, and created all 10 deliverables under `docs/phase-5-6/`. `UNVERIFIED_LIMITATION` records uninspected evidence and is **not** equivalent to an IAM security pass: live activation requires inspecting organization/folder policies wherever permitted and recording any remaining uninspectable scope. Cloud provisioning, deployment, managed PITR, and live `10`/`100`/`500`-VU tests remain `BLOCKED` / `NOT_MEASURED` pending owner decisions (cloud provider, project, region, billing ceiling, Supabase project/region, and worker credential exception) — do not populate live target allowlists or attempt deployment beforehand (`OD-ARCH-01`, `OD-OPS-01`, `OD-TEST-01`, `OD-TEST-02`, `OD-SEC-01`, `OD-PRD-01`).
  - **Phase 5.7 Live Staging Performance, Recovery & Resilience Validation (`[Blocked on Phase 5.6 External Activation Prerequisites]`):** Begins **only** after Phase 5.6's external activation prerequisites and live cloud deployment are genuinely satisfied. Required evidence: live `100`-VU baseline, live `500`-VU MVP acceptance, managed cloud PITR restore with measured RPO/RTO, and live external telemetry delivery (not additional local simulations).
  - **Phase 5 Remaining Operational Gates (`[Blocked / Pending]`):** Live cloud provisioning & staging deploy, live staging `100`-user baseline and **500 concurrent students** (MVP acceptance gate pending `OD-ARCH-01`, `OD-TEST-01`, `OD-TEST-02`), managed cloud PITR RPO/RTO drill + external observability receiver (`OD-OPS-01`), `TIME_EXPIRED` background sweep worker (`OD-ARCH-02`), closed student pilot (ages 10–14, `OD-PRD-01`), and Phase 4 content exit gates.
- **Performance & Availability Gates:** 0 lost acknowledged responses; 0 duplicate scores; p95 targets met at 500 concurrent sessions.
- **Exit Criteria:** Pilot sign-off, security checklist green, legal/parental consent sign-off complete.

### Phase 6 — Production Launch (MVP 1.0)
- **Objective:** Launch AISSEE Class 6 & Class 9 single-choice MCQ platform to public students.
- **Dependencies:** Phase 5 gates passed (including child-privacy legal sign-off).
- **Deliverables:** Production cutover, DNS/CDN/WAF activation, on-call/incident runbooks, 99.9% monthly / 99.95% exam-window availability SLO tracking.

### Phase 7 — JNVST, Historical Archive Expansion & Additional Question Types
- **Objective:** Expand into multi-examination & multi-format assessments (`FR-006`, `FR-021`).
- **Deliverables:** JNVST Class 6 & 9 historical papers + mock blueprints (Mental Ability figure questions, Arithmetic, Language), Multiple Correct MCQ, True/False, Fill in the Blanks, Numerical, and Match-the-Following evaluators via Question Type Registry, plus configurable per-paper English-only / regional-only / bilingual support (`NFR-010`, `ADR-009`).

### Phase 8 — OMR & Handwriting Evaluation
- **Objective:** Support hybrid paper-based testing (`FR-022`).
- **Deliverables:** Printable question papers + standardized OMR templates, upload portal, Python OMR bubble recognition, OCR + AI-assisted handwritten evaluation with advisory confidence scores and human review queue.

### Phase 9 — Scaling, Ecosystem Expansion & Mobile Applications (Android & iOS)
- **Objective:** Scale progressively toward **100,000 registered students** and **5,000+ concurrent sessions**, introduce the Parent/Guardian portal, and deliver native/mobile Android and iOS clients on top of the existing API-first backend (`ADR-010`).
- **Dependencies:** Production web platform (`Phases 1–6`) validated; OpenAPI/JSON Schema contracts finalized across all student endpoints.
- **Deliverables:**
  - **Platform Scaling & Parent Portal:** Read replicas / Redis caching layer, horizontal autoscaling validated by progressive load tests (`2,000 -> 5,000+` concurrent sessions), and Parent/Guardian progress portal (`FR-023`).
  - **API Contract Validation:** Automated OpenAPI & JSON Schema contract verification with generated TypeScript DTOs for multi-client parity (without creating a separate mobile backend).
  - **Android & iOS Application Development (`ADR-010`):** Build Android and iOS student apps (preferred candidate: React Native with Expo; alternative: Flutter) sharing backend APIs, contracts, and non-UI utilities only.
  - **Mobile Auth & Device Security:** OAuth 2.0 / OIDC + PKCE login, Android Keystore / iOS Keychain token storage, device/session management, and remote revocation (`SEC-012`).
  - **Mobile Offline Response Sync:** Encrypted local recovery buffer, delta synchronization, server ack tracking, `409` multi-device conflict handling, and `now >= expires_at` enforcement.
  - **Advisory Push Notifications & Accessibility:** Reminders, result alerts, and security/revocation alerts (`FR-024`, never authoritative for deadlines), plus mobile screen-reader (TalkBack/VoiceOver) accessibility (`NFR-009`).
  - **Mobile QA Gates:** Physical/emulator Android & iOS device matrix testing, binary secret-scan & mobile security testing, and low-bandwidth (`3G` / packet-loss) performance testing.
- **Exit Criteria:** OpenAPI contract tests green; Android & iOS apps pass offline/sync, security, accessibility, and 5,000+ concurrent load gates without relaxing any server-authoritative rules.

---

## 3. Key Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| **Submission burst DB connection exhaustion** | Failed or slow exam submissions | Connection pooling, lightweight sync payload, transactional idempotency, dedicated burst load tests in Phase 5. |
| **AI extraction math/diagram hallucinations** | Wrong questions or answers shown to students | Strict JSON schema validation, advisory confidence flagging, mandatory side-by-side PDF review, independent answer-key verification, and four-eyes approval (`FR-018`). |
| **Child privacy / DPDP non-compliance** | Legal block to production launch | Treat parental consent & data-minimization review as hard gate before Phase 6 (`SEC-011`). |
| **Copyright claims on past papers** | Content takedowns | Source attribution & rights-verification checklist required prior to publishing (`FR-020`). |
| **Multi-tab or expiry-submit race conditions** | Lost or double-scored answers | `active_session_token` conflict detection (`FR-008`), server sync acknowledgement (`FR-009`), and row-locked conditional state transitions (`IN_PROGRESS -> SUBMITTED`). |

---

## 4. Open Decisions

| ID | Topic | Decision Needed |
| :--- | :--- | :--- |
| **OD-ROAD-01** | **Pilot Cohort Size & Content Target** | How many full-length AISSEE Class 6 & 9 papers must be ingested before Phase 5 closed pilot? |
| **OD-ROAD-02** | **Scheduled Exam Windows vs. On-Demand** | Will MVP 1.0 launch with on-demand mock tests only, or also scheduled live-window tests (which drive peak concurrency bursts)? |
