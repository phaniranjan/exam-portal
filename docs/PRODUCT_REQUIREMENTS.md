# Product Requirements Document (PRD) — Exam Portal

**Version:** 1.0  
**Status:** Draft for Review  
**Target Release (MVP 1.0):** AISSEE – Class 6 & Class 9  
**Future Expansion:** JNVST (Class 6 & Class 9) and additional competitive examinations

---

## 1. Product Vision & Objectives

**Exam Portal** is a scalable, multi-examination Computer-Based Testing (CBT) and assessment platform built initially for Indian school entrance examinations, starting with **AISSEE** (All India Sainik Schools Entrance Examination) and expanding to **JNVST** (Jawahar Navodaya Vidyalaya Selection Test) for **Class 6** and **Class 9**.

### Strategic Objectives
1. **Authentic CBT Experience:** Deliver a responsive, distraction-free examination environment tailored for students aged **10–14**, featuring zero advertisements, clean typography, KaTeX mathematical notation, diagram support, and reading comprehension passages.
2. **Reliable & Fair Assessment:** Guarantee server-authoritative timing, durable attempt recovery across browser refreshes or network interruptions, zero pre-submission answer-key exposure, and deterministic server-side scoring.
3. **Reusable Multi-Exam Platform:** Model exam configurations, marking schemes, sections, and question types dynamically rather than hardcoding AISSEE-specific rules.
4. **Scalable Content Pipeline:** Enable non-engineering content managers to digitize PDF past papers using AI-assisted extraction (Gemini) backed by mandatory four-eyes human review before publication.
5. **Progressive Growth:** Support an initial production target of **500 concurrent students** and scale cleanly toward **100,000 registered students** and **5,000+ concurrent sessions** (validated via load testing), with future support for paper-based OMR and handwritten answer evaluation.

---

## 2. Target Users & Personas

| Persona | Age / Role | Primary Goals | Key Constraints |
| :--- | :--- | :--- | :--- |
| **Student Candidate** | Ages 10–14 (Class 6 & 9 aspirants) | Discover past/mock papers, practice by subject, complete timed CBT tests without losing progress, review explanations and weak areas. | Simple UI, large tap targets, reliable recovery on unstable home Wi-Fi/mobile data, zero ads, child privacy protections. |
| **Parent / Guardian** *(Future)* | Guardian of minor student | Consent to child account creation, monitor study consistency and topic progress. | Minimal PII collection, explicit consent workflow, no public performance rankings. |
| **Content Manager** | Subject Matter Expert / Preparer | Upload official PDFs, run/inspect AI extraction, fix math/diagrams/passages, tag subjects/topics, submit drafts for review. | Cannot self-approve content for live publication (four-eyes rule). |
| **Reviewer** | Senior Academic Reviewer | Side-by-side verify extracted questions, options, diagrams, and answer keys against original PDFs; approve or reject drafts. | Must be a distinct user from the uploader/preparer. |
| **Platform Administrator** | System / Operations Admin | Manage exam categories, user roles, publication approvals, answer-key revisions/re-evaluation policies, and audit logs. | Strict RBAC, MFA, immutable audit trails. |

---

## 3. Current Baseline vs. Target Scope

- **`[Current]` Implemented in Repository:**
  - Responsive landing page (`app/page.tsx`) linking to sample test route `/test/[paperId]`.
  - Interactive CBT UI (`TestExamClient.tsx`, `QuestionCard.tsx`, `QuestionPalette.tsx`, `TimerHeader.tsx`, `SubmitModal.tsx`, `MathText.tsx`) with KaTeX math rendering, reading passage display, mark-for-review, clear response, and `localStorage` state persistence (`hooks/useCBT.ts`).
  - Sample 5-question AISSEE Class 6 paper (`lib/mockData.ts` and `supabase/seed.sql`).
  - Initial PostgreSQL schema (`supabase/migrations/001_initial_schema.sql`) and server scoring route (`POST /api/submit-test`).
- **`[Proposed]` Target MVP 1.0 (Phases 1–6):**
  - Authenticated student accounts (with child-privacy/parental-consent compliance), `/dashboard` catalog, `/results/[attemptId]` persistent analytics, server-authoritative attempt lifecycle & debounced response sync, isolated answer keys, Admin & Review portal, Python/Gemini PDF ingestion pipeline, CI/CD, and load-tested 500-concurrent-user production deployment.
- **`[Future]` Post-MVP (Phases 7–9):**
  - JNVST Class 6 & 9, additional question types (Multiple Correct, Numerical, True/False, Fill in the Blanks, Match the Following, Assertion/Reason), bilingual English/Hindi papers, printable papers + OMR/handwritten upload evaluation, parent portal, and native mobile apps.

---

## 4. Functional Requirements

### 4.1 Student Portal & Paper Discovery

| ID | Requirement | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-001** | **Exam & Paper Catalogue:** Students shall browse published examinations (AISSEE initially; JNVST later) filtered by exam, class (6 or 9), year, and mode (previous-year paper, mock test, subject practice). | `[Proposed]` | `/dashboard` lists only `is_published = true` paper versions with duration, marks, and question count; Dashboard API p95 `< 500 ms`. |
| **FR-002** | **Practice Mode vs. Exam Mode:** The portal shall support both **Exam Mode** (strict server deadline, auto-submit, answers withheld until submission) and **Practice Mode** (untimed or soft-timed, subject/topic filtering, optional immediate explanation check). | `[Proposed]` | Mode is recorded on the attempt; Exam Mode never leaks `correct_option` or `explanation` prior to submission. |
| **FR-003** | **Student Authentication & Profile:** Students shall sign in to access exams, persist attempt history, and resume attempts across devices. | `[Proposed]` | Unauthenticated users cannot start persisted production exams; authenticated student only accesses their own attempts. |
| **FR-004** | **Question Bookmarking:** Students shall bookmark questions during review or practice for later revision. | `[Proposed]` | Bookmarks persist per student and can be filtered from `/dashboard`. |

### 4.2 Examination & Assessment Engine

| ID | Requirement | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-005** | **Configurable Exam Rules:** The engine shall read exam duration, section rules, per-question marks, negative marking, randomization, attempt limits, and availability windows from paper configuration rather than hardcoding rules. | `[Proposed]` | Adding a new exam paper with different duration or marking scheme requires zero code changes. |
| **FR-006** | **Extensible Question Types:** MVP 1.0 shall support Single Choice MCQ (`[Current]`) and Multiple Correct MCQ (`[Proposed]`), backed by an extensible evaluator registry for future types (True/False, Fill in the Blanks, Numerical, Match the Following, Assertion/Reason, Descriptive). | `[Current]` / `[Proposed]` | Adding a new question type requires registering a schema + evaluator without rewriting navigation UI. |
| **FR-007** | **Server-Authoritative Attempt Lifecycle:** Starting an exam creates a durable attempt record on the server with authoritative `started_at` and `expires_at` (`CREATED -> IN_PROGRESS -> EXPIRED / SUBMITTED -> EVALUATED`). | `[Proposed]` | Client clock manipulation cannot extend `expires_at`; background expiry finalizes abandoned attempts with last synced answers. |
| **FR-008** | **Single Active Session Guard:** Only one active browser tab/session per in-progress attempt shall mutate responses at a time, with clear conflict notification. | `[Proposed]` | Opening the same attempt in a second tab detects session conflict via session token/version and prevents silent overwrite. |
| **FR-009** | **Debounced & Periodic Response Sync:** Changed responses shall sync via debounced batches and periodic sync (~10–15s) using idempotency keys and version tracking; UI only marks an answer as safely persisted after server acknowledgement. | `[Proposed]` | Network drop preserves unsynced changes locally (`localStorage`) and flushes them on reconnect without data loss. |
| **FR-010** | **Idempotent Server-Side Scoring & Submission:** Submitting an attempt shall be idempotent and score responses exclusively on the server against protected answer keys. | `[Current]` / `[Proposed]` | Duplicate `POST` submits return the same evaluated result without double-scoring or duplicate records. |

### 4.3 CBT User Experience

| ID | Requirement | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-011** | **CBT Workspace & Navigation:** Provide question stem (KaTeX math + diagrams), linked reading passages, A–D options, Previous / Save & Next, Clear Response, Mark for Review, and a color-coded Question Palette (`not_visited`, `unanswered`, `answered`, `marked_for_review`). | `[Current]` / `[Proposed]` | Implemented for text/KaTeX/passages; diagram rendering (`diagram_url`) and `answered_and_marked` nuance to be completed in Phase 2. |
| **FR-012** | **Display Timer & Auto-Submit:** Display countdown `HH:MM:SS` synchronized to server deadline and trigger submission automatically at `00:00:00` with zero grace period. | `[Current]` / `[Proposed]` | Even if the browser closes, server/worker finalizes the attempt at `expires_at`. |
| **FR-013** | **Distraction-Free Session:** Zero advertisements, promotional popups, or behavioral trackers inside active exam sessions or anywhere on the student portal. | `[Current]` | Verified by layout/DOM audit and security/privacy review. |

### 4.4 Results & Performance Analytics

| ID | Requirement | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-014** | **Persistent Results & Solution Review:** After evaluation, students shall view a persistent results URL (`/results/[attemptId]`) displaying total marks, max marks, percentage, accuracy, correct/incorrect/unanswered counts, time spent, and question-by-question explanations. | `[Proposed]` | Refreshing `/results/[attemptId]` loads persisted evaluation data from PostgreSQL without re-scoring. |
| **FR-015** | **Subject, Topic & Historical Analytics:** Results and dashboard shall break down accuracy by subject/topic and compare historical attempts to highlight weak areas. | `[Proposed]` | Subject-wise breakdown available for every evaluated attempt; historical trend visible on student dashboard. |

### 4.5 Admin, Content Management & PDF Ingestion

| ID | Requirement | Status | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **FR-016** | **Admin Taxonomy & Paper Management:** Authorized admins/content managers shall create exams, classes, subjects, topics, and question papers with RBAC enforcement. | `[Proposed]` | Unauthenticated or student accounts receive HTTP `403` on all `/admin` and management APIs. |
| **FR-017** | **Asynchronous AI PDF Ingestion:** Content managers shall upload source PDFs (stored in object storage) to trigger an asynchronous Python + Gemini extraction pipeline extracting questions, options, passages, KaTeX math, diagrams, and bounding-box/page references. | `[Proposed]` | Upload returns a job ID immediately; failures are logged with retry/DLQ tracking without blocking Next.js. |
| **FR-018** | **Mandatory Human Review & Four-Eyes Publication:** AI-extracted drafts shall never auto-publish. A reviewer distinct from the preparer/uploader must inspect the draft side-by-side with source PDF pages and approve before publishing an immutable version. | `[Proposed]` | System blocks publication if `reviewer_id === preparer_id`; published paper pins exact immutable `question_version` IDs. |
| **FR-019** | **Answer-Key Revisions & Re-evaluation:** Corrections to a published answer key shall create a new revision requiring approval and execute an explicit, audited re-evaluation policy on affected attempts. | `[Proposed]` | Every score recalculation writes an audit entry and preserves original attempt audit history. |
| **FR-020** | **Copyright & Licensing Check:** Each source paper must record source attribution/rights verification before publication is permitted. | `[Proposed]` | Publishing checklist enforces rights-verification metadata on the source document. |

### 4.6 Future Capabilities (Out of MVP 1.0 Scope)

| ID | Requirement | Target Phase |
| :--- | :--- | :--- |
| **FR-021** | **JNVST Class 6 & 9 & Multilingual Support:** Full JNVST papers and bilingual English/Hindi rendering. | Phase 7 |
| **FR-022** | **Paper-Based Assessment (OMR & Handwriting):** Printable papers, scanned OMR sheet parsing, OCR + AI-assisted handwritten evaluation with confidence scores and human review. | Phase 8 |
| **FR-023** | **Parent/Guardian Portal & Mobile Apps:** Guardian consent management, progress view, native Android/iOS clients. | Phases 8–9 |

---

## 5. Non-Functional Requirements

| ID | Category | Requirement & Target |
| :--- | :--- | :--- |
| **NFR-001** | **Latency — Dashboard** | Dashboard API p95 response time `< 500 ms`. |
| **NFR-002** | **Latency — Test Start & Navigation** | First question available p95 `< 2 s`; in-test question navigation p95 `< 200 ms` once question bundle is loaded locally. |
| **NFR-003** | **Payload Efficiency** | Initial paper question payload `< 1 MB` compressed (excluding binary diagram/image assets). |
| **NFR-004** | **Availability** | `99.9%` monthly uptime; `99.95%` availability during scheduled examination windows. |
| **NFR-005** | **Durability & Consistency** | Zero loss of server-acknowledged responses; submission operations must be idempotent and transactionally consistent. |
| **NFR-006** | **Scalability** | Stateless Next.js application tier; initial production validated for **500 concurrent students**, architected for progression to **5,000+ concurrent sessions** and **100,000 registered students** (measured separately via load tests). |
| **NFR-007** | **Security** | Zero pre-submission answer-key leakage; server-side RBAC + PostgreSQL RLS defense-in-depth; no service-role keys in browser bundles; rate-limited endpoints. |
| **NFR-008** | **Child Privacy & Ad-Free** | Data minimization, no behavioral/ad tracking, parental consent & legal review required prior to production launch. |
| **NFR-009** | **Accessibility & Responsiveness** | Usable on mobile, tablet, and desktop screens (360px+); keyboard-accessible options, sufficient color contrast, and screen-reader labels (not relying on color alone in Question Palette). |
| **NFR-010** | **Multilingual Readiness** | UTF-8 storage and schema structure supporting `locale` variants (English & Hindi initially) without schema rewrites. |

---

## 6. MVP 1.0 Scope Summary & Exclusions

- **Included in MVP 1.0:** Student authentication, AISSEE Class 6 & 9 MCQ exams and practice mode, `/dashboard`, `/test/[paperId]`, `/results/[attemptId]`, server-authoritative timing & debounced sync, diagram support, admin review/publish portal with four-eyes approval, async Python/Gemini PDF ingestion, CI/CD, and load/security validation for 500 concurrent users.
- **Excluded from MVP 1.0:** JNVST rollout (Phase 7), Numerical/Matching/Descriptive question types (Phase 7), OMR & handwritten paper scanning (Phase 8), native mobile apps & parent portal (Phase 9).

---

## 7. Open Decisions

| ID | Topic | Question to Resolve Before Implementation |
| :--- | :--- | :--- |
| **OD-PRD-01** | **Student Auth & Parental Consent Flow** | What exact age-gating and guardian verification mechanism (e.g., guardian email/OTP consent) satisfies Indian DPDP Act requirements for ages 10–14? *(Requires legal review prior to Phase 6 launch.)* |
| **OD-PRD-02** | **Practice Mode Answer Reveal Policy** | Should Practice Mode reveal answers immediately after each question ("Tutor Mode") or only per-section / on finish? |
| **OD-PRD-03** | **Re-evaluation Policy Scope** | When an answer key is corrected post-publication, should all historical completed attempts be re-evaluated automatically or only attempts within an active contest/window, and should students retain original vs. revised score history? |
| **OD-PRD-04** | **Multilingual MVP Timing** | Is Hindi translation/bilingual toggle required for AISSEE Class 6/9 in MVP 1.0 or deferred to Phase 7? |
