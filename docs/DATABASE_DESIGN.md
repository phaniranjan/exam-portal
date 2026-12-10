# Database Design Specification — Exam Portal

**Version:** 1.0  
**Status:** Draft for Review  
**Database Engine:** PostgreSQL (Supabase managed initially; cloud-agnostic standard SQL)

---

## 1. Current Baseline vs. Target Data Model

### 1.1 `[Current]` Existing Tables (`supabase/migrations/001_initial_schema.sql`)
1. `public.exams` (`id`, `slug`, `name`, `target_classes`, `created_at`)
2. `public.test_papers` (`id`, `exam_id`, `title`, `year`, `target_class`, `duration_minutes`, `total_marks`, `sections`, `is_published`, `created_at`)
3. `public.passages` (`id`, `paper_id`, `title`, `content`, `created_at`)
4. `public.questions` (`id`, `paper_id`, `passage_id`, `section`, `question_number`, `question_text`, `diagram_url`, `options`, `correct_option`, `marks`, `negative_marks`, `explanation`, `created_at`)
5. `public.user_attempts` (`id`, `user_id`, `paper_id`, `started_at`, `completed_at`, `score`, `max_score`, `responses`, `palette_status`, `is_submitted`, `created_at`)

### 1.2 Baseline Findings Requiring Migration
- **Answer-key leakage:** `questions` stores `correct_option` and `explanation` directly on a publicly readable table.
- **Guest attempt RLS gap:** `user_attempts` permits `SELECT`/`UPDATE` wherever `user_id IS NULL`.
- **Missing versioning & lifecycle:** `questions` and `test_papers` are mutable in place; `user_attempts` lacks `status`, `expires_at`, `idempotency_key`, `version`, and `active_session_token`.
- **Seed vs. Mock discrepancy:** `lib/mockData.ts` sums question marks to `12` (`3+3+2+2+2`) while `mockTestPaper.total_marks` and `seed.sql` specify `13`; `seed.sql` uses section `'Language'` while `mockData.ts` uses `'Language (English)'`.

---

## 2. Logical Entity-Relationship Diagram (`[Proposed]` Target)

```mermaid
erDiagram
    EXAMS ||--o{ TEST_PAPERS : "has"
    EXAMS ||--o{ SUBJECTS : "defines"
    SUBJECTS ||--o{ TOPICS : "contains"
    TEST_PAPERS ||--o{ TEST_PAPER_VERSIONS : "publishes"
    TEST_PAPER_VERSIONS ||--o{ TEST_PAPER_SECTIONS : "organizes"
    TEST_PAPER_VERSIONS ||--o{ TEST_PAPER_QUESTIONS : "pins"
    QUESTIONS ||--o{ QUESTION_VERSIONS : "versions"
    QUESTION_VERSIONS ||--|| QUESTION_ANSWER_KEYS : "protects"
    QUESTION_VERSIONS ||--o{ QUESTION_TRANSLATIONS : "localizes"
    PASSAGES ||--o{ QUESTION_VERSIONS : "contextualizes"
    TEST_PAPER_QUESTIONS }o--|| QUESTION_VERSIONS : "references"

    PROFILES ||--o{ USER_ROLES : "assigned"
    PROFILES ||--o{ USER_ATTEMPTS : "takes"
    TEST_PAPER_VERSIONS ||--o{ USER_ATTEMPTS : "instantiates"
    USER_ATTEMPTS ||--o{ ATTEMPT_RESPONSES : "records"
    USER_ATTEMPTS ||--|| ATTEMPT_RESULTS : "produces"

    SOURCE_DOCUMENTS ||--o{ INGESTION_JOBS : "processed_by"
    INGESTION_JOBS ||--o{ EXTRACTED_QUESTIONS : "produces"
    EXTRACTED_QUESTIONS ||--o{ CONTENT_REVIEW_HISTORY : "audited_by"
    ADMIN_AUDIT_LOGS }o--|| PROFILES : "actor"
```

---

## 3. Domain Entity Specifications

### 3.1 Identity & Access (`[Proposed]`)
- **`profiles`**: `id` (UUID, PK referencing auth user), `display_name`, `birth_year` / age-group flag, `guardian_consent_status`, `created_at`, `updated_at`. Minimizes PII for minors (`NFR-008`).
- **`user_roles`**: `id` (UUID PK), `user_id` (FK -> `profiles`), `role` (`student`, `admin`, `content_manager`, `reviewer`, `guardian`), `granted_by`, `created_at`. Unique `(user_id, role)`.
- **`guardian_relationships`** *(Future)*: Links guardian profile to student profile with consent proof timestamp.

### 3.2 Examination & Taxonomy (`[Current]` + `[Proposed]`)
- **`exams`** `[Current]`: Top-level exam category (`aissee`, `jnvst`).
- **`subjects` & `topics`** `[Proposed]`: Hierarchical syllabus taxonomy linked to `exam_id` and `target_class` (`6` or `9`) enabling subject/topic analytics (`FR-015`).
- **`test_papers`** `[Current]`: Logical paper container (`exam_id`, `title`, `year`, `target_class`, `paper_mode`: `previous_year | mock | practice`).
- **`test_paper_versions`** `[Proposed]`: Immutable snapshot created upon publication (`version_number`, `status`: `draft | in_review | approved | published | archived`, `duration_minutes`, `total_marks`, `config_json`, `published_at`, `prepared_by`, `approved_by` with `CHECK (prepared_by <> approved_by)`).
- **`test_paper_sections`** `[Proposed]`: Section order, display name, navigation rules, and per-section configuration for a `paper_version_id`.

### 3.3 Question Bank, Versioning & Answer-Key Separation (`[Proposed]`)
- **`questions`** `[Current -> Evolved]`: Stable logical question identity (`id`, `exam_id`, `subject_id`, `topic_id`, `question_type`, `difficulty`, `created_at`).
- **`question_versions`** `[Proposed]`: Immutable student-safe content (`id`, `question_id`, `version_number`, `passage_id`, `stem_json` / `question_text`, `options_json`, `diagram_path`, `source_page`, `source_bbox`, `status`, `created_by`, `approved_by`, `created_at`). **Contains zero answer keys or explanations.**
- **`question_answer_keys`** `[Proposed]`: **Strictly isolated table** (`question_version_id` PK/FK, `answer_payload` JSONB supporting single/multi/numerical/matching answers, `marks`, `negative_marks`, `explanation`, `revision_number`, `updated_by`, `approved_by`, `updated_at`).
- **`passages`** `[Current -> Evolved]`: Shared comprehension passages (`id`, `title`, `content`, `locale`, `created_at`).
- **`test_paper_questions`** `[Proposed]`: Join table pinning exact `paper_version_id`, `section_id`, `question_version_id`, `question_number` (unique per paper version), and optional paper-specific mark overrides.

### 3.4 Multilingual Data Model (`[Proposed]`, `NFR-010`)
- **`question_translations` & `passage_translations`**: Keyed by `(question_version_id, locale)` and `(passage_id, locale)` with default `'en'` and future `'hi'` (Hindi), storing localized `stem`, `options`, and `explanation` (answer-key explanations stored in a restricted translation/key table or server-only projection).
- *Open Decision (`OD-DB-01`):* Choose between dedicated translation tables vs. JSONB locale maps (`{ "en": ..., "hi": ... }`). Translation tables simplify SQL filtering and independent reviewer approval per language.

### 3.5 Attempts, Response Sync & Results (`[Current]` + `[Proposed]`)
- **`user_attempts`** `[Current -> Evolved]`:
  - Columns: `id` (UUID PK), `user_id` (UUID NOT NULL in production), `paper_version_id` (FK), `mode` (`exam | practice`), `status` (`CREATED | IN_PROGRESS | EXPIRED | SUBMITTED | EVALUATED`), `started_at`, `expires_at`, `submitted_at`, `evaluated_at`, `active_session_token`, `last_sync_version`, `submit_idempotency_key` (UNIQUE per attempt/request), `responses_snapshot` (JSONB for fast live recovery), `palette_status` (JSONB), `created_at`, `updated_at`.
- **`attempt_responses`** `[Proposed]`: Normalized per-question response rows (`attempt_id`, `question_version_id`, `response_payload` JSONB, `palette_status`, `client_version`, `idempotency_key`, `is_correct`, `marks_awarded`, `updated_at`) with `UNIQUE (attempt_id, question_version_id)`.
  - *Hybrid Strategy:* Live exam sync can upsert changed rows into `attempt_responses` in small batches (or update `responses_snapshot` + fan out on evaluation) — see `OD-DB-02`.
- **`attempt_events`** `[Proposed]`: Append-only timeline (`STARTED`, `TAB_TAKEOVER`, `SYNC_BATCH`, `SUBMITTED`, `EXPIRED`, `RE_EVALUATED`) for dispute investigation and observability.
- **`attempt_results`** `[Proposed]`: Immutable evaluation summary (`attempt_id` PK, `key_revision_used`, `score`, `max_score`, `accuracy`, `correct_count`, `incorrect_count`, `unanswered_count`, `section_breakdown` JSONB, `topic_breakdown` JSONB, `evaluated_at`).

### 3.6 Content Ingestion, Review & Audit (`[Proposed]`)
- **`source_documents`**: Original PDF object-storage path, SHA-256 checksum (duplicate PDF check), `exam_id`, `year`, `target_class`, `copyright_verified` (boolean), `rights_notes`, `uploaded_by`, `created_at`.
- **`ingestion_jobs`**: `id`, `source_document_id`, `status` (`QUEUED | PROCESSING | EXTRACTED | FAILED | DEAD_LETTER`), `attempt_count`, `error_message`, `started_at`, `completed_at`.
- **`extracted_questions`**: Raw Gemini JSON, normalized JSON, `confidence_score`, `source_page`, `bbox_json`, `cropped_diagram_path`, `validation_errors` JSONB, `review_status` (`PENDING | EDITED | APPROVED | REJECTED`), `promoted_question_version_id`.
- **`content_review_history`**: Tracks every edit, reviewer comment, approval, or rejection (`reviewer_id`, `action`, `diff_json`, `created_at`).
- **`admin_audit_logs`**: Append-only log (`actor_id`, `action`, `target_type`, `target_id`, `metadata`, `created_at`).
- **`bookmarked_questions`** `[Proposed]`: `(user_id, question_id, created_at)` for `FR-004`.

---

## 4. Indexing, Constraints & Transactions

### Key Indexes
- `exams(slug)` (unique); `test_papers(exam_id, year, target_class)`.
- `test_paper_versions(status, published_at)` for fast dashboard catalog queries (`NFR-001`).
- `test_paper_questions(paper_version_id, question_number)` (unique + ordered fetch).
- `user_attempts(user_id, created_at DESC)` and partial index `user_attempts(status, expires_at) WHERE status = 'IN_PROGRESS'` for the background expiry worker.
- `attempt_responses(attempt_id, question_version_id)` (unique).
- `ingestion_jobs(status, created_at)` for worker polling/queue inspection.

### Critical Constraints & Transactions
- **Four-Eyes Constraint:** `CHECK (prepared_by IS DISTINCT FROM approved_by)` on `test_paper_versions` and `question_versions` publication records.
- **Transactional Submission (`SubmitAttempt`):** Locks `user_attempts` row `FOR UPDATE`, verifies `status IN ('CREATED', 'IN_PROGRESS')` and `now() <= expires_at` (or marks `EXPIRED` if past deadline), evaluates against `question_answer_keys`, writes `attempt_results` and `attempt_responses` marks, and transitions status to `EVALUATED` atomically.
- **No Binary Blobs in PostgreSQL:** All PDFs and diagrams live in Object Storage; PostgreSQL stores object paths only.

---

## 5. Row Level Security (RLS) Strategy

RLS acts as a **second line of defense** behind Next.js API authorization (`SEC-003`):
- **`exams`, `subjects`, `topics`, `passages`, `test_paper_versions`, `question_versions`:** Public/student `SELECT` permitted **only** when `status = 'published'`. Zero `INSERT/UPDATE/DELETE` for `anon` or `authenticated` student roles.
- **`question_answer_keys`:** **RLS enabled with ZERO public/student policies.** Accessible exclusively by server-side privileged/service role during evaluation or post-evaluation result retrieval, and by `content_manager`/`reviewer` via authorized backend routes.
- **`user_attempts`, `attempt_responses`, `attempt_results`:** Student `SELECT` allowed only when `auth.uid() = user_id`. Direct client `INSERT`/`UPDATE` via anon/JWT key is blocked (or restricted so `score`, `status`, `expires_at` cannot be client-modified); mutations go through Next.js API Route Handlers.
- **`source_documents`, `ingestion_jobs`, `extracted_questions`, `admin_audit_logs`:** Zero student access; restricted to server-side admin/worker roles.

---

## 6. Migration, Backward Compatibility & Retention

1. **Incremental Migration Path:**
   - **Migration `002` (Phase 1):** Create `question_answer_keys`, backfill from `questions`, update `questions` RLS/projection, harden `user_attempts` with `status`, `expires_at`, `idempotency_key`, and remove open `user_id IS NULL` policies.
   - **Migration `003+` (Phases 2–4):** Introduce `profiles`, `user_roles`, `test_paper_versions`, `question_versions`, `attempt_responses`, `attempt_results`, `source_documents`, `ingestion_jobs`, `extracted_questions`, and `admin_audit_logs` via additive, non-breaking migrations.
2. **Retention & Archival:**
   - Completed `attempt_events` and historical `user_attempts` older than active retention thresholds can be archived/partitioned by year once table metrics justify partitioning.
   - Account deletion workflow (child privacy compliance) must support cascading or anonymizing student `profiles` and attempts on verified guardian/user request.

---

## 7. Open Decisions

| ID | Topic | Unresolved Physical Schema Choice |
| :--- | :--- | :--- |
| **OD-DB-01** | **Multilingual Storage Shape** | Separate `question_translations` table vs. JSONB locale columns on `question_versions`. |
| **OD-DB-02** | **Live Sync Storage Pattern** | Upsert individual `attempt_responses` rows during every 10–15s sync vs. updating `responses_snapshot` JSONB on `user_attempts` during the live test and normalizing into `attempt_responses` once at submission (to minimize DB row lock churn during 5,000+ concurrent bursts). |
| **OD-DB-03** | **Answer-Key Revision Storage** | Whether `question_answer_keys` keeps immutable revision rows (`(question_version_id, revision_number)`) and `attempt_results` pins `answer_key_id` for full auditability during re-evaluations. |
