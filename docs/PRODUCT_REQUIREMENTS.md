# Product Requirements Document (PRD) — Exam Portal

**Version:** 1.3
**Status:** Draft for Review
**Target Release (MVP 1.0):** AISSEE – Class 6 & Class 9 (Responsive Web, Single-Choice MCQ)
**Future Expansion:** JNVST (Class 6 & Class 9), additional question types, paper-based evaluation, and Android/iOS mobile applications (`Phase 9`)

---

## 1. Product Vision & Objectives

**Exam Portal** is a scalable, multi-examination Computer-Based Testing (CBT) and assessment platform built initially for Indian school entrance examinations, starting with **AISSEE** (All India Sainik Schools Entrance Examination) and expanding to **JNVST** (Jawahar Navodaya Vidyalaya Selection Test) for **Class 6** and **Class 9**.

### Strategic Objectives
1. **Authentic CBT Experience:** Deliver a responsive, distraction-free examination environment tailored for students aged **10–14**, featuring zero advertisements, clean typography, KaTeX mathematical notation, diagram support, and reading comprehension passages.
2. **Reliable & Fair Assessment:** Guarantee server-authoritative timing, durable attempt recovery across browser refreshes or network interruptions, zero pre-submission answer-key exposure, and deterministic server-side scoring.
3. **Reusable Multi-Exam Platform:** Model exam configurations, marking schemes, sections, and question types dynamically rather than hardcoding AISSEE-specific rules.
4. **Scalable Content Pipeline:** Enable non-engineering content managers to digitize PDF past papers using AI-assisted extraction (Gemini) backed by mandatory human review and four-eyes approval before publication.
5. **Progressive Growth:** Support an initial production capacity of **500 concurrent students** and scale progressively toward **100,000 registered students** and **5,000+ concurrent sessions** (validated separately via load testing), with future support for paper-based OMR and handwritten answer evaluation.

---

## 2. Target Users & Personas

| Persona | Age / Role | Primary Goals | Key Constraints |
| :--- | :--- | :--- | :--- |
| **Student Candidate** | Ages 10–14 (Class 6 & 9 aspirants) | Discover past/mock papers, practice by subject, complete timed CBT tests without losing progress, review explanations and weak areas. | Simple UI, large tap targets, reliable recovery on unstable home Wi-Fi/mobile data, zero ads, child privacy protections. |
| **Parent / Guardian** | Guardian of minor student | **Phase 2:** Register via verified email, grant/withdraw verifiable consent, provision `1..N` child accounts (`username + PIN`), reset PINs, recover/deactivate/erase accounts. **Phase 9:** Monitor child study consistency & analytics. | Minimal child PII (no required child email/phone), explicit consent workflow, separated guardian vs. student exam sessions, no public rankings. |
| **Content Manager** | Subject Matter Expert / Preparer | Upload official PDFs, run/inspect AI extraction, fix math/diagrams/passages, tag subjects/topics, submit drafts for review. | Cannot self-approve content for live publication (four-eyes rule). |
| **Reviewer** | Senior Academic Reviewer | Side-by-side verify extracted questions, options, diagrams, and answer keys independently against original PDFs; approve or reject drafts. | Must be a distinct user from the uploader/preparer. |
| **Platform Administrator** | System / Operations Admin | Manage exam categories, user roles, publication approvals, answer-key revisions/re-evaluation policies, and audit logs. | Strict RBAC, MFA, immutable audit trails. |

---

## 3. Current Baseline vs. Target Scope

- **`[Current]` Implemented in Repository (`Phase 1` Complete):**
  - Responsive landing page (`app/page.tsx`) linking to sample test route `/test/[paperId]`.
  - Interactive CBT UI (`components/exam/TestExamClient.tsx`, `QuestionCard.tsx`, `QuestionPalette.tsx`, `TimerHeader.tsx`, `SubmitModal.tsx`, `MathText.tsx`) with KaTeX math rendering, reading passage display, mark-for-review, clear response, and `localStorage` state persistence (`hooks/useCBT.ts`).
  - Sample 5-question AISSEE Class 6 paper (`lib/mockData.ts` and `supabase/seed.sql`) with public-safe DTO projection (`PUBLIC_QUESTION_COLUMNS`).
  - Pure TDD domain modules (`src/domain/assessment/`, `src/domain/attempts/`) and server-authoritative transactional attempt lifecycle RPCs + API endpoints (`POST /api/attempts`, `PATCH /api/attempts/[attemptId]/sync`, `POST /api/attempts/[attemptId]/submit`).
  - PostgreSQL migrations `001`–`004` (`question_answer_keys` isolation, `attempt_evaluations` revision history, transactional lock-guarded RPCs, and Stage B column-level `questions` / `user_attempts` privilege lockdown) + GitHub Actions CI (`typecheck`, `lint`, `vitest run`, `next build`, bundle security scan, and PostgreSQL 16 integration suite).
- **`[Proposed]` MVP 1.0 Student & Guardian Capabilities (Phase 2, launched in Phase 6):**
  - Guardian email onboarding, verifiable parental consent (`OD-SEC-01` / `OD-PRD-01`), multi-child account management (`1 -> N`), student `username + PIN` login with short-lived server-managed sessions, PIN reset, account recovery, deactivation, and DPDP erasure workflows, `/dashboard` catalog, `/results/[attemptId]` persistent analytics, single-choice MCQ timed exams and practice mode, diagram support, and bookmarks.
- **`[Proposed]` MVP 1.0 Operational / Admin & Ingestion Capabilities (Phases 3–4, required to operate MVP 1.0):**
  - RBAC-protected Admin & Review portal, immutable question/paper versioning, answer-key revisions with audited evaluation history, and asynchronous Python/Gemini PDF ingestion with mandatory human verification and four-eyes approval.
- **`[Future]` Post-MVP Expansion (Phases 7–9):**
  - JNVST Class 6 & 9, Multiple Correct MCQ and additional question types (Numerical, True/False, Fill in the Blanks, Match the Following, Assertion/Reason, Descriptive), bilingual English/Hindi papers, printable papers + OMR/handwritten upload evaluation, parent portal, and native/mobile Android and iOS clients consuming the same backend APIs.

---

## 4. Functional Requirements

### 4.1 Student Portal & Paper Discovery

| ID | Requirement | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-001** | **Exam & Paper Catalogue:** Students shall browse published examinations (AISSEE initially; JNVST later) filtered by exam, class (6 or 9), year, and mode: **Previous-Year Examination**, **Full-Length Mock Examination**, **Subject-Wise Practice**, **Topic/Subtopic-Wise Practice**, and **Randomized Practice**. | `[Proposed]` | `/dashboard` lists only published `test_paper_versions` and eligible practice configurations with duration, marks, and question count; Dashboard API p95 `< 500 ms`. |
| **FR-002** | **Practice Mode vs. Exam Mode:** The portal shall keep **Examination Mode** (Previous-Year Exams and Full-Length Mock Exams with strict server deadline, `TIME_EXPIRED` auto-submit, answers withheld until evaluation) separate from **Practice Mode** (Subject-Wise, Topic/Subtopic-Wise, and Randomized Practice). | `[Proposed]` | Mode is recorded on the attempt; Exam Mode never leaks `correct_option` or `explanation` prior to submission/evaluation. |
| **FR-003** | **Guardian Onboarding, Student Auth (`Username + PIN`), Consent & Recovery (`OD-SEC-01`):** Verified guardians register via email, record provisional consent attestation (`consent_records` — public registration gated on `OD-PRD-01` DPDP sign-off), provision and manage `1..N` student profiles (`username + PIN`), reset PINs, recover accounts, and deactivate/erase accounts. Students sign in with `username + PIN` (no personal child email required) into an independent, opaque, short-lived server-managed session. | `[Proposed]` | Unauthenticated or non-consented accounts cannot start persisted exams; guardian sessions cannot take student exams; student reads/writes run via Next.js backend ownership checks (`service_role`, not `auth.uid()` RLS); PINs are salted/hashed, never logged, and protected by rate limiting/lockout; PIN reset or deactivation immediately revokes active student sessions; email-possession verification alone is never treated as statutory DPDP approval. |
| **FR-004** | **Question Bookmarking:** Students shall bookmark questions during review or practice for later revision. | `[Proposed]` | Bookmarks persist per student and can be filtered from `/dashboard`. |

### 4.2 Examination & Assessment Engine

| ID | Requirement | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-005** | **Configurable Exam Rules:** The engine shall read exam duration, section rules, per-question marks, negative marking, randomization, attempt limits, and availability windows from paper configuration rather than hardcoding rules. | `[Proposed]` | Adding a new exam paper with different duration or marking scheme requires zero code changes. |
| **FR-006** | **Extensible Question Types:** MVP 1.0 shall support **Single-Choice MCQ** (`[Current]`) exclusively, backed by an extensible evaluator registry for future types (Multiple Correct MCQ, True/False, Fill in the Blanks, Numerical, Match the Following, Assertion/Reason, Descriptive in Phase 7+). | `[Current]` / `[Proposed]` | Adding a future question type (including Multiple Correct MCQ) requires registering a schema + evaluator without rewriting CBT navigation UI. |
| **FR-007** | **Server-Authoritative Attempt Lifecycle:** Starting an exam creates a durable attempt record on the server with authoritative `started_at` and `expires_at` (`CREATED -> IN_PROGRESS -> SUBMITTED -> EVALUATED`). When `now >= expires_at` (server UTC clock, zero grace period), expiry triggers automatic submission with `submission_reason = TIME_EXPIRED`. | `[Proposed]` | Client clock manipulation cannot extend `expires_at`; at or past `expires_at`, background expiry automatically submits abandoned attempts using the last successfully synchronized responses, safely and idempotently under concurrent requests. |
| **FR-008** | **Single Active Session Guard:** Only one active browser tab/session per in-progress attempt shall mutate responses at a time, with clear conflict notification. | `[Proposed]` | Opening the same attempt in a second tab detects session conflict via `active_session_token` and prevents silent overwrite. |
| **FR-009** | **Debounced & Periodic Response Sync:** Changed responses shall sync via debounced batches and periodic sync (~10–15s) using idempotency keys and version tracking; UI only marks an answer as safely persisted after server acknowledgement. | `[Proposed]` | Network drop preserves unsynced changes locally (`localStorage`) and flushes them on reconnect without data loss. |
| **FR-010** | **Idempotent Server-Side Scoring & Submission:** Submitting an attempt (manual `USER_SUBMITTED` when `now < expires_at`, or automatic `TIME_EXPIRED` when `now >= expires_at`) shall be idempotent, concurrency-safe, and evaluate responses exclusively on the server against protected `question_answer_keys`. | `[Current]` / `[Proposed]` | Duplicate/retried submit requests with the same idempotency key and payload return the same evaluated result without creating a second evaluation; reusing an idempotency key with a different payload is rejected. |

### 4.3 CBT User Experience

| ID | Requirement | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-011** | **CBT Workspace & Navigation:** Provide question stem (KaTeX math + diagrams), linked reading passages, A–D options, Previous / Save & Next, Clear Response, Mark for Review, and a color-coded Question Palette (`not_visited`, `unanswered`, `answered`, `marked_for_review`). | `[Current]` / `[Proposed]` | Implemented for text/KaTeX/passages; diagram rendering (`diagram_url`) and `answered_and_marked` nuance to be completed in Phase 2. |
| **FR-012** | **Display Timer & Auto-Submission on Expiry:** Display countdown `HH:MM:SS` synchronized to server deadline; at `now >= expires_at` (zero grace period), trigger automatic submission (`submission_reason = TIME_EXPIRED`) using last successfully synchronized responses. | `[Current]` / `[Proposed]` | Even if the browser closes, the background expiry processor submits and evaluates the attempt when `now >= expires_at` with `submission_reason = TIME_EXPIRED`. |
| **FR-013** | **Distraction-Free Session:** Zero advertisements, promotional popups, or behavioral trackers inside active exam sessions or anywhere on the student portal. | `[Current]` | Verified by layout/DOM audit and security/privacy review. |

### 4.4 Results & Performance Analytics

| ID | Requirement | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-014** | **Persistent Results & Solution Review:** After evaluation, students shall view a persistent results URL (`/results/[attemptId]`) displaying total marks, max marks, percentage, accuracy, correct/incorrect/unanswered counts, time spent, and question-by-question explanations. | `[Proposed]` | Refreshing `/results/[attemptId]` loads persisted `attempt_evaluations` data from PostgreSQL without re-scoring. |
| **FR-015** | **Subject, Topic & Historical Analytics:** Results and dashboard shall break down accuracy by subject/topic and compare historical attempts to highlight weak areas. | `[Proposed]` | Subject-wise breakdown available for every evaluated attempt; historical trend visible on student dashboard. |

### 4.5 Admin, Content Management & PDF Ingestion (Operational MVP)

| ID | Requirement | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-016** | **Admin Taxonomy & Paper Management:** Authorized admins/content managers shall create exams, classes, subjects, topics, and question papers with RBAC enforcement. | `[Proposed]` | Unauthenticated or student accounts receive HTTP `403` on all `/admin` and management APIs. |
| **FR-017** | **Bulk Asynchronous AI PDF Ingestion (20-Year Archive):** Content managers shall upload single or bulk batches of digital and scanned PDFs (stored privately in object storage) with checksum duplicate checks, triggering per-document asynchronous Python + Gemini extraction jobs extracting stems, options, passages, KaTeX math, diagrams, answer keys, and page provenance. | `[Proposed]` | Bulk upload tracks batch and individual document status; single document failures retry/fail independently; raw output, validation errors, and source pages are preserved. |
| **FR-018** | **Mandatory Human Review, Classification Check & Four-Eyes Publication:** AI-extracted drafts, suggested classifications (`subject`, `topic`, `subtopic`, `difficulty`), and Gemini confidence scores (advisory signals only) shall never auto-publish content. Every extracted question, classification, and answer key must be independently verified against the source PDF by a reviewer distinct from the preparer before publishing an immutable version, with quality dashboards and manual correction fallback for failed extractions. | `[Proposed]` | System blocks publication if `reviewer_id === preparer_id`; no confidence threshold can bypass human review; near-duplicates and missing options/diagrams/LaTeX errors are flagged before publication. |
| **FR-019** | **Answer-Key Revisions & Audited Re-evaluation:** Corrections to a published answer key shall create an approved answer-key revision without automatically altering historical scores or published historical papers. Any re-evaluation under an explicitly approved policy must create a **new evaluation revision** (`attempt_evaluations`) while preserving original evaluation results in full history. | `[Proposed]` | Original evaluation rows are never silently overwritten; every evaluation revision records the exact `paper_version_id` and per-question `question_version_id` + `answer_key` revision used; uncorrected keys do not trigger auto re-evaluation without policy approval. |
| **FR-020** | **Copyright & Licensing Check:** Each source paper must record source attribution/rights verification before publication is permitted. | `[Proposed]` | Publishing checklist enforces rights-verification metadata on the source document. |
| **FR-025** | **Immutable Historical Examination Papers:** A published previous-year examination paper (`HISTORICAL_OFFICIAL`) must reproduce the exact original paper (paper version, exact `question_version_id`s, question ordering, original unshuffled options, passages, marks, negative marking, duration, sections, and language presentation) immutably. | `[Proposed]` | Historical published papers never shuffle options and cannot be silently altered in place; corrections create new versions without mutating prior papers or previous attempts. |
| **FR-026** | **Central Approved Reusable Question Bank:** Published, classified questions (retaining immutable `exam`, `class`, `origin_year`, `subject`, `topic`, `subtopic`, `question_type`, `difficulty`, `locale`, and `source_document_id`/page provenance on `question_versions`) reside in a central bank for reuse across generated mock/practice papers without duplicating question content or relying on mutable parent metadata. | `[Proposed]` | Reused questions reference the exact `question_version_id` and remain traceable back to source PDF/year. |
| **FR-027** | **Intelligent Mock Paper Generator (Blueprint-Driven):** Generate configurable mock/practice papers exclusively from `status = 'published'` central bank questions supporting exam/class isolation (`AISSEE` != `JNVST`, `Class 6` != `Class 9` unless explicitly configured), official or custom blueprints, subject/topic/subtopic/difficulty distributions (non-hardcoded, e.g., illustrative `Easy 25% / Medium 50% / Difficult 25%`), total count, marks, negative marks, duration, language restrictions, randomization, optional option shuffling (persisting exact per-attempt displayed `option_id` order and scoring against canonical `option_id`), logical duplicate prevention (`question_id`), and configurable recency avoidance. *(Privileged admin preview against `approved` unreleased questions is a separate non-student workflow.)* | `[Proposed]` | Excludes `draft`, `in_review`, `rejected`, and unreleased `approved` questions from student mocks; **fails closed** when eligible questions are insufficient (never silently relaxes constraints); draft mocks may be discarded/regenerated (new run/version), while published or attempt-linked papers are strictly immutable. |
| **FR-028** | **Configurable Practice Recency & Repeat Rules:** Practice modes (`Subject-Wise`, `Topic-Wise`, `Randomized`) and mock generation shall retain exact `question_version_id`s in attempt history while enforcing recency/repeat avoidance on **logical `question_id`** by default (so revised versions of attempted questions count as seen), with explicit opt-in for wrong-answer repetition and configurable recency windows (no hardcoded permanent default). | `[Proposed]` | If exclusions make a blueprint impossible, generation fails closed with bucket-level diagnostics. |

### 4.6 Future Capabilities (Out of MVP 1.0 Scope)

| ID | Requirement | Target Phase |
| :--- | :--- | :--- |
| **FR-021** | **JNVST, Multiple Correct MCQ & Additional Question Types:** Full JNVST Class 6 & 9 papers, Multiple Correct MCQ, True/False, Numerical, Fill in the Blanks, Match the Following, Assertion/Reason, and bilingual English/Hindi rendering. | Phase 7 |
| **FR-022** | **Paper-Based Assessment (OMR & Handwriting):** Printable papers, scanned OMR sheet parsing, OCR + AI-assisted handwritten evaluation with advisory confidence scores and human review. | Phase 8 |
| **FR-023** | **Parent/Guardian Portal & Mobile Clients (Android/iOS):** Guardian consent management, progress view, and Android/iOS applications consuming the shared API-first backend (`ADR-010`) with offline recovery sync and device/session management. | Phase 9 |
| **FR-024** | **Advisory Push Notifications:** Exam schedule reminders, result availability alerts, account/security alerts, and device revocation signals (never authoritative for timing, submission, or deadlines). | Phase 9 |

---

## 5. Non-Functional Requirements

| ID | Category | Requirement & Target |
| :--- | :--- | :--- |
| **NFR-001** | **Latency — Dashboard** | Dashboard API p95 response time `< 500 ms`. |
| **NFR-002** | **Latency — Test Start & Navigation** | First question available p95 `< 2 s`; in-test question navigation p95 `< 200 ms` once question bundle is loaded locally. |
| **NFR-003** | **Payload & Bandwidth Efficiency** | Initial paper question payload `< 1 MB` compressed (excluding binary diagram/image assets); delta-only response sync and compact DTOs suitable for low-bandwidth mobile networks. |
| **NFR-004** | **Availability** | `99.9%` monthly uptime; `99.95%` availability during scheduled examination windows. |
| **NFR-005** | **Durability & Consistency** | Zero loss of server-acknowledged responses; submission and deadline-expiry operations must be idempotent, concurrency-safe, and transactionally consistent. |
| **NFR-006** | **Scalability** | Stateless Next.js application tier; initial production validated for **500 concurrent students**, architected for progression to **5,000+ concurrent sessions** and **100,000 registered students** (measured separately via load tests). |
| **NFR-007** | **Security** | Zero pre-submission answer-key leakage; application-level auth/RBAC/ownership checks on all privileged (`service_role`) operations plus PostgreSQL RLS defense-in-depth; no `service_role` keys in browser bundles; rate-limited endpoints. |
| **NFR-008** | **Child Privacy & Ad-Free (All Platforms)** | Data minimization, zero ads, no behavioral/ad tracking across Web and future Android/iOS clients; parental consent & legal review mandatory blockers prior to production launch. |
| **NFR-009** | **Accessibility & Responsiveness** | Usable on mobile, tablet, and desktop screens (360px+) and future native mobile apps (TalkBack/VoiceOver); keyboard-accessible options, sufficient color contrast, and screen-reader labels (not relying on color alone in Question Palette). |
| **NFR-010** | **Multilingual Readiness** | UTF-8 storage and per-paper configurable language display (`ENGLISH_ONLY`, `REGIONAL_ONLY`, or `BILINGUAL`) subject to official exam rules (`ADR-009`), supporting English & Hindi initially without schema rewrites. |

---

## 6. MVP 1.0 Scope Summary & Exclusions

- **Student-Facing MVP 1.0:** Student authentication, AISSEE Class 6 & 9 **single-choice MCQ** exams and practice mode, `/dashboard`, `/test/[paperId]`, `/results/[attemptId]`, server-authoritative timing (`TIME_EXPIRED` auto-submission, zero grace period) & debounced sync, and diagram support.
- **Operational MVP 1.0 Prerequisites:** Admin & four-eyes review portal, immutable versioning, evaluation revision history, async Python/Gemini PDF ingestion, CI quality gates, and 500-concurrent-student load/security validation + child-privacy legal sign-off.
- **Excluded from MVP 1.0:** JNVST rollout (Phase 7), Multiple Correct MCQ / Numerical / Matching / Descriptive question types (Phase 7), OMR & handwritten paper scanning (Phase 8), native mobile apps & parent portal (Phase 9).

---

## 7. Open Decisions

| ID | Topic | Question to Resolve Before Implementation |
| :--- | :--- | :--- |
| **OD-PRD-01** | **Statutory DPDP Parental Consent Verification Method** | Technical guardian/student auth architecture is resolved under `OD-SEC-01` (guardian email auth + opaque student `username + PIN` sessions). Because email verification proves email-address possession only and **not** legal adulthood or legal guardianship under India's DPDP Act, Phase 2 must not enable open public student onboarding or treat email-possession verification as statutory approval. What statutory verifiable-parental-consent mechanism (e.g., DigiLocker/e-KYC or legally approved guardian verification artifact) satisfies final legal review prior to Phase 6 public launch? *(Hard public-onboarding & production launch blocker.)* |
| **OD-PRD-02** | **Practice Mode Answer Reveal Policy** | Should Practice Mode reveal answers immediately after each question ("Tutor Mode") or only per-section / on finish? |
| **OD-PRD-03** | **Re-evaluation Policy Scope** | Keep re-evaluation policy open: when an approved answer-key revision is published, under what explicit policy/authorization should new `attempt_evaluations` revisions be triggered (all historical attempts, active window attempts only, or manual batch), and how are notifications handled? *(No automatic re-evaluation without an approved policy.)* |
| **OD-PRD-04** | **Multilingual MVP Timing** | Is Hindi/regional bilingual display (`ADR-009`) required for AISSEE Class 6/9 in MVP 1.0 (`ENGLISH_ONLY` vs. `BILINGUAL` per paper) or deferred to Phase 7? |
| **OD-PRD-05** | **Insufficient Question Pool UX** | **Open *(Provisional Recommendation)*:** Display exact bucket-level shortfall diagnostics (subject/topic/subtopic/difficulty shortage); any blueprint adjustment must be an explicit admin or user action (never automatic/silent relaxation). |
| **OD-PRD-06** | **Recency Avoidance Window** | **Open *(Provisional Recommendation)*:** Keep recency configurable per blueprint/practice config with no permanent hardcoded default; if a provisional fallback default is required during prototyping, use the last `3` completed attempts on that exam/class (`FR-028`). |
