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

### Phase 1 — Foundation, Architecture, Security & CI
- **Objective:** Stabilize the existing MVP baseline, eliminate answer-key and RLS vulnerabilities, extract testable domain logic, and establish the first mandatory CI gates.
- **Dependencies:** Approved design documentation & ADRs.
- **Deliverables:**
  - `lib/supabaseServer.ts` (`service_role` server client guarded against browser import and gated behind app-layer auth/RBAC/ownership checks) + strict `PublicQuestion` projection (`SEC-001`).
  - Incremental migration `002` separating `question_answer_keys`, hardening `user_attempts` RLS (`SEC-002`), and adding lifecycle/idempotency/`submission_reason` and `attempt_evaluations` revision fields (`FR-007`, `FR-010`, `FR-019`).
  - Pure domain modules (`assessment/scoring`, `attempts/lifecycle`) built via TDD with risk-based exhaustive unit tests on scoring, deadlines, sync validation, authorization, and idempotency.
  - Fix mock/seed discrepancies (`total_marks` 12 vs 13, `Language` section naming) and `submit-test` paper-ID resolution.
  - Establish Vitest unit test runner and initial `.github/workflows/ci.yml` mandatory gates (`tsc --noEmit`, `eslint`, `vitest run`, `next build`). *(Note: CI does not exist yet in the current repository.)*
- **Entry Criteria:** Documentation baseline reviewed.
- **Exit Criteria:** Zero answer-key exposure in client bundles/props; critical domain tests pass; initial CI gates green on `main`.

### Phase 2 — Student Portal & Durable CBT (Student-Facing MVP)
- **Objective:** Deliver the complete student-facing AISSEE Class 6 & Class 9 single-choice MCQ experience.
- **Dependencies:** Phase 1 complete; student authentication choice resolved (`OD-SEC-01`).
- **Deliverables:**
  - Student authentication (`FR-003`) & minimal child-safe `profiles`.
  - `/dashboard` exam & paper catalog (`FR-001`) with Practice vs. Exam mode (`FR-002`) and Question Bookmarks (`FR-004`).
  - Durable attempt APIs: `POST /api/attempts` (start/resume + single-tab lock `FR-008`), `PATCH /api/attempts/[id]/sync` (debounced 10–15s sync `FR-009`), `POST /api/attempts/[id]/submit` (idempotent, concurrency-safe `USER_SUBMITTED` / `TIME_EXPIRED`), plus background expiry auto-submit worker (`FR-012`).
  - Diagram rendering (`diagram_url`) in `components/exam/QuestionCard.tsx` and KaTeX `trust: false` hardening (`SEC-010`).
  - Persistent `/results/[attemptId]` reading `attempt_evaluations` with subject/topic breakdown and historical attempt comparison (`FR-014`, `FR-015`).
- **Performance Gate:** Dashboard API p95 `< 500 ms`; First question p95 `< 2 s`; paper payload `< 1 MB` compressed.
- **Exit Criteria:** Planned Playwright E2E suite passes for login → start → refresh recovery → deadline expiry (`TIME_EXPIRED`) → persistent `/results/[attemptId]`.

### Phase 3 — Admin Portal, Central Question Bank & Blueprint Mock Generator (Operational MVP Prerequisite)
- **Objective:** Empower content managers and reviewers to manage exams, topic/subtopic taxonomy, immutable historical papers, the central reusable question bank, and blueprint-driven mock generation without developer intervention.
- **Dependencies:** Phase 2 complete; RBAC (`user_roles`), `paper_blueprints`, and versioning migrations applied.
- **Deliverables:**
  - RBAC-protected `(admin)/admin/*` workspace (`SEC-003`).
  - Exam, class, subject, topic, and subtopic (`topics.parent_topic_id`) taxonomy management (`FR-016`).
  - Immutable `question_versions`, `test_paper_versions` (distinguishing `HISTORICAL_OFFICIAL` vs. `GENERATED_MOCK`, plus per-paper `language_mode` config per `ADR-009`), approved `question_answer_keys` revisions, and explicit policy-gated re-evaluation creating new `attempt_evaluations` revisions (`FR-018`, `FR-019`; no automatic historical re-evaluation on key edit without an approved policy).
  - Central reusable question bank & blueprint-driven `MockPaperGenerator` (`paper_blueprints`, `generated_paper_runs`, exam/class pool isolation, fail-closed shortfall checking, reproducible seeds, and configurable practice/recency rules per `FR-025`–`FR-028`, `ADR-011`).
  - `admin_audit_logs` tracking all administrative mutations (`SEC-009`).
- **Exit Criteria:** Four-eyes constraint verified by integration tests (`preparer !== reviewer`); historical & generated versions immutable once published/started; generator fails closed on insufficient eligible questions; re-evaluation preserves original scores.

### Phase 4 — Bulk 20-Year Python/Gemini PDF Ingestion & Quality Review (Operational MVP Prerequisite)
- **Objective:** Digitize ~20 years of historical AISSEE/JNVST papers across digital and scanned PDFs accurately with AI assistance, advisory classification/confidence signals, and mandatory human verification.
- **Dependencies:** Phase 3 Question Bank & Object Storage ready; durable queue (`OD-ARCH-02`) selected.
- **Deliverables:**
  - Standalone Python worker (`/ingestion`) using `pdf2image`, `google-genai`, and Pydantic/JSON Schema validation + `pytest` suite.
  - Single & bulk PDF batch upload (`ingestion_batches`, `ingestion_jobs`) with SHA-256 duplicate PDF detection, digital & scanned/OCR page processing, per-document retries/partial-batch failure isolation, and copyright verification metadata (`FR-017`, `FR-020`, `SEC-008`).
  - Diagram cropping, shared passage linking, LaTeX math formatting, AI-assisted classification suggestions (`subject`, `topic`, `subtopic`, `difficulty`), near-duplicate detection (`text_fingerprint`), advisory `confidence_score` signals, and bounding-box/page provenance capture.
  - Extraction quality dashboard, prioritized review queues, manual fallback correction workflow for degraded/failed scans, and side-by-side PDF review UI (`FR-018`) requiring independent answer-key verification and four-eyes approval before promoting drafts to `question_versions`.
- **Exit Criteria:** Multi-year sample AISSEE Class 6 & 9 PDFs (digital & scanned) bulk-ingested, partial batch failures isolated, answers & classifications independently verified against source PDFs, approved by a second reviewer, and playable as both historical papers and generated mocks.

### Phase 5 — Pilot, Performance, Security & Infrastructure Validation
- **Objective:** Validate scalability, security, reliability, and child-privacy compliance under realistic load before public launch.
- **Dependencies:** Phases 1–4 complete; cloud hosting provider selected (`OD-ARCH-01`, `ADR-008`); legal/privacy sign-off initiated (`OD-PRD-01`).
- **Deliverables:**
  - Load test suite simulating **500 concurrent students** (MVP acceptance profile) including simultaneous exam starts, 15s sync waves, and a simultaneous submission/expiry burst.
  - Security & penetration verification (RLS cross-user tests, `service_role` RBAC bypass checks, answer-key checks, rate-limiting verification, upload fuzzing).
  - Closed pilot with real students (10–14 age group) validating mobile responsiveness, KaTeX legibility, and UX.
  - Backup & PITR restore drill, OpenTelemetry monitoring, and alerting runbooks.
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
