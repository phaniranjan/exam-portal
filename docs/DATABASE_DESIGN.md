# Database Design Specification — Exam Portal

**Version:** 1.3
**Status:** Draft for Review
**Database Engine:** PostgreSQL (Supabase as initial candidate; cloud-agnostic standard SQL)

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
- **Missing versioning & lifecycle:** `questions` and `test_papers` are mutable in place; `user_attempts` lacks `status`, `submission_reason`, `expires_at`, `idempotency_key`, `last_sync_version`, and `active_session_token`.
- **No evaluation revision history:** Original scores would be overwritten if an attempt were re-evaluated after an answer-key fix.
- **Seed vs. Mock discrepancy:** `lib/mockData.ts` sums question marks to `12` (`3+3+2+2+2`) while `mockTestPaper.total_marks` and `supabase/seed.sql` specify `13`; `supabase/seed.sql` uses section `'Language'` while `lib/mockData.ts` uses `'Language (English)'`.

### 1.3 Review of Existing Logical Model for Historical Bank & Mock Generation
A review of the existing logical model (`v1.1`) confirms that **9 of the core capabilities are already supported without duplicating tables**:
- **Already Supported (`[Proposed]` in `v1.1`):** `source_documents`, `ingestion_jobs`, `extracted_questions`, `question_versions`, `question_answer_keys` (revisions), `test_paper_versions`, `test_paper_questions` (reuse/pinning), `subjects` & `topics`, `content_review_history`, and `admin_audit_logs` (publication history).
- **Genuine Gaps Identified (Targeted Additions Only):**
  1. **Batch-level 20-year upload tracking & non-global checksums:** Add `ingestion_batches` and link `source_documents`/`ingestion_jobs` via `batch_id`, plus `file_size_bytes`, `page_count`, `pdf_kind`, `reprocess_revision`, and a non-unique `sha256_checksum` index (with scoped reprocessing uniqueness rather than a global unique checksum constraint) on `source_documents`.
  2. **Immutable provenance & classification snapshots on `question_versions`:** Add self-referencing `topics.parent_topic_id` (subtopics), and pin `exam_id`, `target_class`, `subject_id`, `topic_id`, `subtopic_id`, `difficulty`, `question_type`, `locale`, `source_document_id`, `origin_year`, `source_page`, `source_bbox`, and `text_fingerprint` directly on immutable `question_versions` (never relying on mutable parent `questions` metadata for historical reconstruction).
  3. **Historical vs. Generated Paper Separation, Logical Uniqueness & Option Order Persistence:** Add `test_papers.paper_origin` (`HISTORICAL_OFFICIAL | GENERATED_MOCK | CURATED_CUSTOM | ADMIN_PREVIEW`), `paper_blueprints`, `generated_paper_runs`, `question_id` + `UNIQUE (paper_version_id, question_id)` on `test_paper_questions` (blocking two versions of the same logical question in one paper), and `user_attempts.question_option_orders` (persisting displayed `option_id` sequences per attempt).

---

## 2. Logical Entity-Relationship Diagram (`[Proposed]` Target)

```mermaid
erDiagram
    EXAMS ||--o{ TEST_PAPERS : "has"
    EXAMS ||--o{ SUBJECTS : "defines"
    EXAMS ||--o{ PAPER_BLUEPRINTS : "configures"
    SUBJECTS ||--o{ TOPICS : "contains"
    TOPICS ||--o{ TOPICS : "subtopic_of"
    TEST_PAPERS ||--o{ TEST_PAPER_VERSIONS : "publishes"
    TEST_PAPER_VERSIONS ||--o{ TEST_PAPER_SECTIONS : "organizes"
    TEST_PAPER_VERSIONS ||--o{ TEST_PAPER_QUESTIONS : "pins"
    PAPER_BLUEPRINTS ||--o{ GENERATED_PAPER_RUNS : "generates"
    TEST_PAPER_VERSIONS ||--o| GENERATED_PAPER_RUNS : "provenance_of"

    QUESTIONS ||--o{ QUESTION_VERSIONS : "versions"
    QUESTION_VERSIONS ||--o{ QUESTION_ANSWER_KEYS : "has_key_revisions"
    QUESTION_VERSIONS ||--o{ QUESTION_TRANSLATIONS : "localizes"
    PASSAGES ||--o{ QUESTION_VERSIONS : "contextualizes"
    TEST_PAPER_QUESTIONS }o--|| QUESTION_VERSIONS : "references"

    PROFILES ||--o{ USER_ROLES : "assigned"
    PROFILES ||--o{ GUARDIAN_STUDENT_LINKS : "links"
    PROFILES ||--o{ CONSENT_RECORDS : "consents"
    PROFILES ||--o| STUDENT_CREDENTIALS : "authenticates_pin"
    PROFILES ||--o{ AUTH_SESSIONS : "holds"
    PROFILES ||--o{ ACCOUNT_RECOVERY_EVENTS : "audits"
    PROFILES ||--o{ USER_ATTEMPTS : "takes"
    TEST_PAPER_VERSIONS ||--o{ USER_ATTEMPTS : "instantiates"
    USER_ATTEMPTS ||--o{ ATTEMPT_RESPONSES : "records"
    USER_ATTEMPTS ||--o{ ATTEMPT_EVALUATIONS : "evaluated_by"
    ATTEMPT_EVALUATIONS ||--o{ ATTEMPT_EVALUATION_ITEMS : "details"
    ATTEMPT_EVALUATION_ITEMS }o--|| QUESTION_ANSWER_KEYS : "traces_key_revision"

    INGESTION_BATCHES ||--o{ SOURCE_DOCUMENTS : "groups"
    SOURCE_DOCUMENTS ||--o{ INGESTION_JOBS : "processed_by"
    INGESTION_JOBS ||--o{ EXTRACTED_QUESTIONS : "produces"
    EXTRACTED_QUESTIONS ||--o{ CONTENT_REVIEW_HISTORY : "audited_by"
    SOURCE_DOCUMENTS ||--o{ QUESTION_VERSIONS : "origin_of"
    ADMIN_AUDIT_LOGS }o--|| PROFILES : "actor"
```

---

## 3. Domain Entity Specifications

### 3.1 Identity, Guardian Onboarding, Credentials & Consent (`[Proposed — Phase 2]`)
Keep the identity and authorization schema decoupled from external authentication providers so guardians can sign in via verified email (Supabase Auth initially) while students authenticate via our server-side `username + PIN` credential/session service—and future school-managed / institutional accounts plug in without schema rewrites:
- **`profiles` (Domain Accounts):** `id` (UUID PK — matches `user_attempts.user_id`), `account_type` (`guardian | student | staff`), `auth_provider` (`supabase_auth | local_pin | future_school_sso`, NULL-safe abstraction), `external_subject_id` (TEXT NULLABLE, unique per provider when set; populated for guardian email accounts via Supabase Auth, NULL for child `username + PIN` accounts), `display_name` (non-identifying display name/nickname for minors), `target_class` (`6 | 9`, nullable), `birth_year` / age-group bracket, `account_status` (`pending_consent | active | suspended | deactivated | erased`), `deactivated_at` TIMESTAMPTZ NULLABLE, `deactivated_by` UUID NULLABLE, `created_at`, `updated_at`. Zero required child email or phone number (`NFR-008`).
- **`user_roles`:** `id` (UUID PK), `user_id` (FK -> `profiles`), `role` (`student`, `guardian`, `admin`, `content_manager`, `reviewer`), `granted_by`, `created_at`. Unique `(user_id, role)`.
- **`guardian_student_links` (`1 -> N` Guardian-to-Child):** `id` (UUID PK), `guardian_user_id` (FK -> `profiles.id`), `student_user_id` (FK -> `profiles.id`), `relationship_label` (`parent | legal_guardian`), `status` (`active | unlinked | revoked`), `linked_at` TIMESTAMPTZ, `revoked_at` TIMESTAMPTZ NULLABLE, `UNIQUE (guardian_user_id, student_user_id)`. Enables one verified guardian to manage multiple child accounts while keeping future institutional/school-managed links extensible.
- **`consent_records` (Child Privacy & Parental Consent Gating):** `id` (UUID PK), `student_user_id` (FK -> `profiles.id`), `guardian_user_id` (FK -> `profiles.id`), `consent_version` TEXT NOT NULL, `verification_method` (`email_possession_attestation | statutory_dpdp_pending | statutory_dpdp_verified`), `legal_assurance_level` (`provisional_non_statutory | statutory_dpdp_verified`) DEFAULT `'provisional_non_statutory'`, `consent_status` (`granted | withdrawn`), `granted_at` TIMESTAMPTZ NOT NULL, `withdrawn_at` TIMESTAMPTZ NULLABLE, `withdrawal_reason` TEXT NULLABLE, `evidence_metadata_json` JSONB (non-secret metadata only; zero raw OTPs/PINs). Student activation requires a `granted` consent record with no later withdrawal (`withdrawn` immediately blocks login and revokes student sessions). **Important:** `email_possession_attestation` only proves email inbox possession and is strictly provisional for gated engineering/internal testing—Phase 2 must not treat it as final legal DPDP parental consent or enable public student onboarding until `OD-PRD-01` is resolved with `statutory_dpdp_verified` legal sign-off.**
- **`student_credentials` (Server-Only `service_role` Access; Zero Client Read):** `student_user_id` (UUID PK, FK -> `profiles.id`), `username` (TEXT UNIQUE NOT NULL — normalized case-insensitively via unique index `LOWER(username)`), `pin_hash` (TEXT NOT NULL — salted memory-hard `Argon2id` or `scrypt` hash; never plaintext or reversible), `pin_updated_at` TIMESTAMPTZ NOT NULL, `pin_reset_required` BOOLEAN DEFAULT `false`, `failed_pin_attempts` INT DEFAULT `0`, `last_failed_at` TIMESTAMPTZ NULLABLE, `locked_until` TIMESTAMPTZ NULLABLE.
- **`auth_sessions` (Separated Auth/Device Sessions vs. Attempt `active_session_token`):** `id` (UUID PK), `user_id` (FK -> `profiles.id`), `session_kind` (`guardian_web | student_web | student_mobile_future`), `token_hash` (TEXT UNIQUE NOT NULL — SHA-256/HMAC digest of opaque session/refresh token; raw tokens never persisted), `issued_at` TIMESTAMPTZ NOT NULL, `expires_at` TIMESTAMPTZ NOT NULL (short-lived TTL for student sessions), `last_seen_at` TIMESTAMPTZ, `revoked_at` TIMESTAMPTZ NULLABLE, `revoked_reason` TEXT NULLABLE (`LOGOUT | PIN_RESET | CONSENT_WITHDRAWN | DEACTIVATED | DEVICE_REVOKED | ADMIN_ACTION`), `device_label` TEXT NULLABLE.
- **`account_recovery_events` (Guardian Recovery & PIN-Reset Audit Trail):** `id` (UUID PK), `target_user_id` (FK -> `profiles.id`), `actor_user_id` (FK -> `profiles.id`), `event_type` (`PIN_RESET | UNLOCK | DEACTIVATED | REACTIVATED | CONSENT_GRANTED | CONSENT_WITHDRAWN | ERASURE_REQUESTED | ERASURE_COMPLETED`), `verification_context` TEXT, `created_at` TIMESTAMPTZ NOT NULL. **Contains zero plaintext/masked PINs or OTP codes.**

### 3.2 Examination, Taxonomy & Mock Blueprints (`[Current]` + `[Proposed]`)
- **`exams`** `[Current]`: Top-level exam category (`aissee`, `jnvst`).
- **`subjects` & `topics`** `[Proposed]`: Hierarchical syllabus taxonomy linked to `exam_id` and `target_class` (`6` or `9`). `topics` includes `parent_topic_id` (nullable self-FK -> `topics.id`) to support **Topic and Subtopic** classification and analytics (`FR-015`).
- **`test_papers`** `[Current -> Evolved]`: Logical paper container (`exam_id`, `title`, `year`, `target_class`, `paper_mode`: `previous_year | mock | practice`, `paper_origin`: `HISTORICAL_OFFICIAL | GENERATED_MOCK | CURATED_CUSTOM | ADMIN_PREVIEW`).
- **`test_paper_versions`** `[Proposed]`: Immutable snapshot created upon publication (`id`, `paper_id`, `version_number`, `status`: `draft | in_review | approved | published | archived`, `is_student_visible` BOOLEAN DEFAULT `true` (`false` for `ADMIN_PREVIEW`), `duration_minutes`, `total_marks`, `allow_option_shuffle` BOOLEAN DEFAULT `false` (always `false` for `HISTORICAL_OFFICIAL`), `language_mode`: `ENGLISH_ONLY | REGIONAL_ONLY | BILINGUAL`, `default_locale`, `permitted_locales`, `config_json`, `published_at`, `prepared_by`, `approved_by` with `CHECK (prepared_by IS DISTINCT FROM approved_by)`). Draft generated versions may be discarded or regenerated (creating a new version); once `published` or referenced by any `user_attempt`, a `test_paper_version` is strictly immutable. See `ADR-009` and `ADR-011`.
- **`test_paper_sections`** `[Proposed]`: Section order, display name, navigation rules, and per-section configuration for a `paper_version_id`.
- **`paper_blueprints`** `[Proposed — New Gap Addition]`: Configurable mock examination & practice-pool templates (`id` UUID PK, `exam_id` FK, `target_class` (`6 | 9`), `name`, `version_number`, `status` (`draft | approved | archived`), `total_questions`, `duration_minutes`, `total_marks`, `marks_policy_json`, `section_distribution_json`, `topic_distribution_json`, `difficulty_distribution_json`, `language_mode`, `permitted_locales`, `allow_option_shuffle`, `recency_exclusion_policy_json` (configurable; no permanent hardcoded default), `allow_wrong_answer_repeat` BOOLEAN DEFAULT `false`, `allow_cross_pool_override` BOOLEAN DEFAULT `false`, `created_by`, `approved_by`, `created_at`, with `UNIQUE (exam_id, target_class, name, version_number)`).
- **`generated_paper_runs`** `[Proposed — New Gap Addition]`: Immutable generation provenance record (`id` UUID PK, `paper_version_id` UNIQUE FK -> `test_paper_versions`, `blueprint_id` FK -> `paper_blueprints`, `blueprint_version` INT, `selection_criteria_json` JSONB, `random_seed` TEXT, `generated_for_user_id` UUID NULLABLE, `is_preview` BOOLEAN DEFAULT `false`, `generated_at` TIMESTAMPTZ, `generated_by` UUID NULLABLE). Regeneration creates a new `generated_paper_runs` + `test_paper_version`.

### 3.3 Question Bank, Immutable Provenance & Answer-Key Separation (`[Proposed]`)
- **`questions`** `[Current -> Evolved]`: Stable logical question identity (`id`, `exam_id`, `target_class`, `created_at`). Mutable convenience pointers (if any) must **never** be used to reconstruct historical papers or published mock classification; all published classification and provenance live on immutable `question_versions`.
- **`question_versions`** `[Proposed]`: Immutable student-safe content **and immutable metadata snapshot** (`id`, `question_id` FK -> `questions`, `version_number`, `passage_id`, `stem_json` / `question_text`, `options_json` using stable canonical `option_id` keys such as `'A'..'D'`, `diagram_path`, `exam_id`, `target_class`, `subject_id`, `topic_id`, `subtopic_id` nullable FK -> `topics`, `question_type`, `difficulty`, `locale`, `source_document_id` nullable FK -> `source_documents`, `origin_year` INT NULLABLE, `source_page`, `source_bbox`, `text_fingerprint` TEXT, `status` (`draft | in_review | approved | published | retired`), `created_by`, `approved_by`, `published_at`, `created_at`, with **unconditional table-level constraint** `CONSTRAINT uq_question_versions_id_question UNIQUE (id, question_id)` and `UNIQUE (question_id, version_number)`). **Contains zero answer keys or explanations.** Student-facing mock/practice generation uses `status = 'published'` exclusively.
- **`question_answer_keys`** `[Proposed]`: **Strictly isolated, revisioned table** (`id` UUID PK, `question_version_id` FK, `revision_number` INT, `is_current` BOOLEAN, `answer_payload` JSONB referencing canonical `option_id`s—never display positions, `marks`, `negative_marks`, `explanation`, `prepared_by`, `approved_by`, `approved_at`, `created_at`, with `UNIQUE (question_version_id, revision_number)` and `CHECK (prepared_by IS DISTINCT FROM approved_by)`). Answer-key corrections create a new approved revision rather than overwriting prior revisions.
- **`passages`** `[Current -> Evolved]`: Shared comprehension passages (`id`, `title`, `content`, `locale`, `created_at`).
- **`test_paper_questions`** `[Proposed]`: Join table pinning exact `paper_version_id`, `section_id`, `question_id`, `question_version_id` (composite FK `(question_version_id, question_id)` -> `question_versions(id, question_id)`), `question_number`, optional paper-specific mark overrides, `UNIQUE (paper_version_id, question_number)`, `UNIQUE (paper_version_id, question_version_id)`, and **`UNIQUE (paper_version_id, question_id)`** (deterministically blocking two versions of the same logical question in one paper).

### 3.4 Multilingual Data Model (`[Proposed]`, `NFR-010`, `ADR-009`)
- Paper-level display policy is configured per `test_paper_versions` (`language_mode`: `ENGLISH_ONLY | REGIONAL_ONLY | BILINGUAL`, `default_locale`, `permitted_locales`) subject to official exam rules (`ADR-009`). Bilingual mode renders English and the selected regional language simultaneously within the same question with one option set and one answer selection.
- **`question_translations` & `passage_translations`** `[Proposed]`: Keyed by `(question_version_id, locale)` and `(passage_id, locale)` with default `'en'` and future `'hi'` / regional locales, storing localized `stem` and `options`; localized explanations live alongside protected answer keys.
- *Unresolved schema detail (`OD-DB-01`):* Dedicated translation tables vs. JSONB locale columns on `question_versions`.

### 3.5 Attempts, Option Orders, Response Sync & Evaluation Revision History (`[Current]` + `[Proposed]`)
- **`user_attempts`** `[Current -> Evolved]`:
  - Columns: `id` (UUID PK), `user_id` (UUID NOT NULL in production), `paper_version_id` (FK -> `test_paper_versions`), `mode` (`exam | practice`), `selected_locale` (validated against paper `permitted_locales` per `ADR-009`), `question_option_orders` (JSONB NOT NULL or per-attempt map `{ "<question_version_id>": ["C","A","D","B"] }` recording the **exact displayed `option_id` sequence** for every question—immutable once the attempt starts; a random seed alone is never sufficient; historical papers always retain canonical `["A","B","C","D"]` order), `status` (`CREATED | IN_PROGRESS | SUBMITTED | EVALUATED`), `submission_reason` (`USER_SUBMITTED | TIME_EXPIRED`, nullable until submitted), `started_at`, `expires_at`, `submitted_at`, `evaluated_at`, `active_session_token`, `last_sync_version`, `submit_idempotency_key`, `submit_request_hash`, `responses_snapshot` (JSONB for recovery), `palette_status` (JSONB), `created_at`, `updated_at`.
  - Uniqueness & idempotency: `UNIQUE (id, submit_idempotency_key)` on `user_attempts` (or dedicated `attempt_idempotency_keys` scoped by `(attempt_id, operation, idempotency_key)` storing `request_hash` and `response_snapshot`); sync batch keys scoped uniquely by `(attempt_id, idempotency_key)`.
- **`attempt_responses`** `[Proposed]`: Persisted per-question response rows (`attempt_id`, `question_version_id`, `response_payload` JSONB storing canonical selected `option_id`, `palette_status`, `client_version`, `idempotency_key`, `updated_at`) with `UNIQUE (attempt_id, question_version_id)`.
- **`attempt_events`** `[Proposed]`: Append-only timeline (`STARTED`, `TAB_TAKEOVER`, `SYNC_BATCH`, `SUBMITTED`, `AUTO_SUBMIT_ON_EXPIRY`, `EVALUATED`, `RE_EVALUATED`) for dispute investigation and observability.
- **`attempt_evaluations`** `[Proposed — Evaluation Revision History]`:
  - Preserves **every** evaluation run without overwriting original results:
  - Columns: `id` (UUID PK), `attempt_id` (FK -> `user_attempts`), `evaluation_revision` (INT, `UNIQUE (attempt_id, evaluation_revision)`), `is_current` (BOOLEAN), `supersedes_evaluation_id` (UUID NULLABLE FK -> `attempt_evaluations`), `evaluation_reason` (`INITIAL_SUBMISSION | ANSWER_KEY_REVISION | ADMINISTRATIVE_CORRECTION`), `paper_version_id` (FK -> `test_paper_versions`), `score`, `max_score`, `accuracy`, `correct_count`, `incorrect_count`, `unanswered_count`, `section_breakdown` JSONB, `topic_breakdown` JSONB, `triggered_by` (UUID NULLABLE), `evaluated_at`.
  - Enforces at most one current evaluation per attempt via partial unique index `UNIQUE (attempt_id) WHERE is_current = true`.
- **`attempt_evaluation_items`** `[Proposed]`: **Per-question traceability** within each evaluation revision (`id` UUID PK, `evaluation_id` FK -> `attempt_evaluations`, `question_version_id` FK -> `question_versions`, `answer_key_id` FK -> `question_answer_keys`, `answer_key_revision` INT, `user_response_snapshot` JSONB, `is_correct` BOOLEAN, `marks_awarded` NUMERIC, `UNIQUE (evaluation_id, question_version_id)`). Recording the exact `question_version_id` and `answer_key_id` / `answer_key_revision` **per evaluated question** guarantees accurate auditability when papers reuse shared questions or when an answer-key correction affects only a single question.

### 3.6 Content Ingestion, Review & Audit (`[Proposed]`)
- **`ingestion_batches`** `[Proposed — New Gap Addition]`: Tracks bulk 20-year PDF upload batches (`id` UUID PK, `name`, `total_documents`, `status` (`QUEUED | IN_PROGRESS | COMPLETED | COMPLETED_WITH_FAILURES | CANCELLED | FAILED`), `created_by`, `created_at`, `completed_at`). Batch status is derived from child `ingestion_jobs`.
- **`source_documents`** `[Proposed -> Extended]`: Original PDF object-storage path, `batch_id` (nullable FK -> `ingestion_batches`), `sha256_checksum` (non-unique indexed—see Section 4), `reprocess_revision` INT DEFAULT `1`, `file_size_bytes`, `page_count`, `pdf_kind` (`DIGITAL | SCANNED | MIXED | UNKNOWN`), `exam_id`, `year`, `target_class`, `copyright_verified` (boolean), `rights_notes`, `uploaded_by`, `created_at`, with scoped `UNIQUE (sha256_checksum, exam_id, target_class, year, reprocess_revision)`.
- **`ingestion_jobs`** `[Proposed -> Extended]`: `id`, `batch_id` (nullable FK -> `ingestion_batches`), `source_document_id`, `status` (`QUEUED | PROCESSING | EXTRACTED | FAILED | CANCELLED | DEAD_LETTER`), `attempt_count`, `next_retry_at`, `cancelled_at`, `error_message`, `started_at`, `completed_at`. Failed jobs are never treated as valid drafts.
- **`extracted_questions`** `[Proposed -> Extended]`: `extraction_origin` (`AUTO_EXTRACTED | MANUAL_FALLBACK`), raw Gemini JSON (`raw_extraction_json`, nullable only for `MANUAL_FALLBACK`), normalized JSON, `confidence_score` (advisory review signal only), `source_document_id`, `source_page`, `page_image_path`, `bbox_json`, `cropped_diagram_path`, `suggested_subject_id`, `suggested_topic_id`, `suggested_subtopic_id`, `suggested_difficulty`, `text_fingerprint`, `near_duplicate_candidate_ids` JSONB, `extraction_flags` TEXT[], `validation_errors` JSONB, `review_status` (`PENDING | EDITED | APPROVED | REJECTED`), `promoted_question_version_id`.
- **`content_review_history`**: Tracks every edit, manual fallback entry, reviewer comment, approval, or rejection (`reviewer_id`, `action`, `diff_json`, `created_at`).
- **`admin_audit_logs`**: Append-only log (`actor_id`, `action`, `target_type`, `target_id`, `metadata`, `created_at`) including publication, preview generation, and mock-generation approvals.
- **`bookmarked_questions`** `[Proposed]`: `(user_id, question_id, created_at)` for `FR-004`.

---

## 4. Indexing, Constraints & Transactions

### Key Indexes
- `exams(slug)` (unique); `test_papers(exam_id, year, target_class, paper_origin)`.
- `topics(exam_id, target_class, parent_topic_id)`.
- `test_paper_versions(status, is_student_visible, published_at)` for fast dashboard catalog queries (`NFR-001`).
- `test_paper_questions(paper_version_id, question_number)` (unique), `test_paper_questions(paper_version_id, question_version_id)` (unique), and **`test_paper_questions(paper_version_id, question_id)` (unique — blocks two versions of the same logical question in one paper)**.
- `question_versions(exam_id, target_class, status, subject_id, topic_id, subtopic_id, difficulty)` and `question_versions(status, text_fingerprint)` (plus `pg_trgm` GIN index for near-duplicate checks) for fast mock-blueprint candidate selection.
- `question_answer_keys(question_version_id, is_current) WHERE is_current = true` for fast scoring lookups.
- Non-unique `idx_source_documents_sha256` on `source_documents(sha256_checksum)` for fast duplicate-file lookup + scoped `UNIQUE (sha256_checksum, exam_id, target_class, year, reprocess_revision)`; `ingestion_jobs(batch_id, status, next_retry_at)` for batch progress & worker retries.
- `user_attempts(user_id, created_at DESC)` and partial index `user_attempts(status, expires_at) WHERE status = 'IN_PROGRESS'` for the background expiry auto-submit worker.
- `attempt_responses(attempt_id, question_version_id)` (unique).
- `attempt_evaluations(attempt_id, evaluation_revision)` (unique) and partial unique index `attempt_evaluations(attempt_id) WHERE is_current = true`; `UNIQUE (attempt_id) WHERE evaluation_revision = 1` prevents duplicate initial evaluations under retries.
- `attempt_evaluation_items(evaluation_id, question_version_id)` (unique).

### Critical Constraints & Transactions
- **Four-Eyes Constraint:** `CHECK (prepared_by IS DISTINCT FROM approved_by)` on `test_paper_versions`, `question_versions` publication records, and `question_answer_keys` revisions.
- **PostgreSQL Composite FK Validity Check (`test_paper_questions` -> `question_versions`):** PostgreSQL requires the referenced columns of a composite foreign key to match a `PRIMARY KEY` or unconditional `UNIQUE` table constraint (partial unique indexes are not valid FK targets). Migrations creating `test_paper_questions` must declare `CONSTRAINT uq_question_versions_id_question UNIQUE (id, question_id)` directly on `public.question_versions` before adding `FOREIGN KEY (question_version_id, question_id) REFERENCES public.question_versions (id, question_id)`.
- **Attempt Option-Order Immutability:** `user_attempts.question_option_orders` (alongside `paper_version_id`, `selected_locale`, `started_at`, and `expires_at`) must be written at attempt start and **never modified afterward**. Enforce this in both application services and a PostgreSQL `BEFORE UPDATE` trigger rejecting changes to `question_option_orders` once `status <> 'CREATED'` (i.e., after attempt start).
- **Exam, Class & Publication Pool Isolation:** Student-facing generator queries filter strictly by `question_versions.exam_id = blueprint.exam_id AND question_versions.target_class = blueprint.target_class AND question_versions.status = 'published'` unless `blueprint.allow_cross_pool_override = true` (explicitly approved). Admin preview workflows (`paper_origin = 'ADMIN_PREVIEW'`, `is_student_visible = false`) are separate privileged flows.
- **Atomic Paper Generation Pinning:** `GenerateMockPaper` runs transactionally, checks recency exclusions by logical `question_id` (unless wrong-answer repetition is explicitly enabled), verifies sufficient eligible questions exist for every requested bucket (failing closed with bucket diagnostics without silent relaxation if short), inserts `test_paper_versions` + `test_paper_questions` + `generated_paper_runs`, and never mutates any `published` or attempt-linked paper version.
- **Concurrency-Safe Submission, Expiry & Idempotency (`SubmitAttempt`):**
  1. Checks idempotency record scoped to `(attempt_id, submit_idempotency_key)` against `submit_request_hash`: if the same key is reused with a **different payload hash**, rejects with `422` / `409` (`IdempotencyKeyConflictError`).
  2. Locks `user_attempts` row `FOR UPDATE`.
  3. If `status IN ('SUBMITTED', 'EVALUATED')`, returns the existing `is_current = true` `attempt_evaluations` record idempotently without creating a second evaluation.
  4. If `status = 'IN_PROGRESS'`: uses the server's authoritative UTC clock (`now()`) to set `submission_reason` (`TIME_EXPIRED` if `now() >= expires_at` or invoked by expiry worker; `USER_SUBMITTED` strictly when `now() < expires_at` on manual submit), updates `status = 'SUBMITTED'`, reads the last synchronized `attempt_responses`, grades each selected canonical `option_id` against its current approved `question_answer_keys` revision (never by display position), inserts `attempt_evaluations` (`evaluation_revision = 1`, `is_current = true`) and per-question `attempt_evaluation_items` (recording `question_version_id` + `answer_key_id`/`answer_key_revision` per question), and transitions `status = 'EVALUATED'` atomically.
- **Explicit Policy-Gated Re-Evaluation (`ReEvaluateAttempts`):** Approving a new `question_answer_keys` revision **never automatically triggers historical re-evaluation**. When an explicitly approved re-evaluation policy (`OD-PRD-03`) authorizes a re-evaluation run, it executes transactionally without mutating prior scores: marks the previous `attempt_evaluations` row `is_current = false` and inserts `evaluation_revision = prev + 1` (`is_current = true`, `supersedes_evaluation_id = prev.id`, `evaluation_reason = 'ANSWER_KEY_REVISION'`) with new per-question `attempt_evaluation_items` referencing the exact `question_version_id` and `answer_key` revision applied to each question.
- **No Binary Blobs in PostgreSQL:** All PDFs and diagrams live in Object Storage; PostgreSQL stores object paths only.

---

## 5. Row Level Security (RLS) Strategy

RLS acts as a **second line of defense** behind Next.js application-layer auth/RBAC (`SEC-003`). Note that **Supabase `service_role` bypasses all RLS policies**; therefore, every privileged operation using `service_role` must first verify caller identity, role, and ownership in the Application Layer.

- **`exams`, `subjects`, `topics`, `passages`, `test_paper_versions`, `question_versions`:** Public/student `SELECT` permitted **only** when `status = 'published'` (and `is_student_visible = true` on `test_paper_versions`). Zero `INSERT/UPDATE/DELETE` for `anon` or `authenticated` student roles.
- **`question_answer_keys`, `student_credentials`, `auth_sessions`, `consent_records`, `account_recovery_events`:** **RLS enabled with ZERO public/student/anon policies.** Accessible exclusively by privileged `service_role` server processes after explicit application-layer authentication, RBAC, and guardian/student ownership verification (e.g., verifying active `guardian_student_links` before allowing a guardian to reset a linked child's PIN or withdraw consent; blocking a guardian session from taking student attempts).
- **`user_attempts`, `attempt_responses`, `attempt_evaluations`, `attempt_evaluation_items`, `bookmarked_questions`:**
  - **Opaque Student Sessions vs. `auth.uid()` RLS:** PIN-authenticated students use opaque server-managed `auth_sessions` tokens verified by Next.js API Route Handlers / Server Components—**not** Supabase Auth JWTs—so PostgreSQL's `auth.uid()` is `NULL` on student requests and **`auth.uid() = user_id` RLS policies do NOT authenticate custom student sessions**.
  - **Access Path:** All student reads (listing attempts, `/results/[attemptId]`, evaluations, and bookmarks) and mutations route exclusively through authenticated Next.js backend handlers using `service_role` **after** explicit application-layer validation of the opaque `auth_sessions` token, `student` role, active consent, and ownership (`user_id === session.user_id`).
  - **Defense-in-Depth RLS:** Direct client `INSERT`/`UPDATE`/`DELETE` via `anon` or `authenticated` is revoked (`004_stage_b_privilege_lockdown.sql`), `anon` has zero `SELECT` privileges on attempts/results/bookmarks, and `authenticated` JWT `SELECT` fails closed whenever `auth.uid()` is `NULL` or does not match `user_id` (covering future Supabase-Auth-backed flows without weakening opaque student-session server guards).
- **`ingestion_batches`, `source_documents`, `ingestion_jobs`, `extracted_questions`, `paper_blueprints`, `generated_paper_runs`, `admin_audit_logs`:** Zero student access; accessed only via server-side privileged workers/APIs after RBAC verification.

---

## 6. Migration, Backward Compatibility & Retention

1. **Incremental Migration Path:**
   - **Migrations `002`–`004` (`Phase 1` Complete):** Separated `question_answer_keys`, added attempt lifecycle/idempotency/`attempt_evaluations` revision history (`002`), added transactional lock-guarded start/sync/submit RPCs (`003`), and enforced Stage B column-level `questions` privileges + `user_attempts` write lockdown (`004`).
   - **Migration `005` (`Phase 2.1` Foundation):** Introduces provider-independent `profiles`, `user_roles`, `guardian_student_links`, `consent_records`, `student_credentials`, `auth_sessions`, and `account_recovery_events` with least-privilege `service_role`-only access (zero permissive `anon`/`authenticated` policies).
   - **Migrations `006`–`011` (`Phases 2.2–2.8` Implemented):** Added guardian onboarding RPCs (`006`), opaque student PIN auth/rate-limit RPCs (`007`), published paper summary RPC (`008`), student bookmarks (`009`), admin taxonomy/question-version lifecycle/audit foundation (`010`), and standalone bank authoring + 1-to-1 versioned answer-key binding (`question_answer_keys.question_version_id`, `superseded_at`, atomic authoring RPCs in `011`).
   - **Migrations `012`–`024` (`Phases 2.9–4.2` Implemented):** Added historical paper provenance/lifecycle (`012`), private PDF ingestion batches/documents/jobs/drafts (`013`), mock blueprints & pinned composition (`014`), published mock listing & start hardening (`015`–`016`), student analytics/priorities/practice sessions (`017`–`021`), ingestion quality/audit hardening (`022`), Phase 4.2 content coverage & readiness metadata/RPCs (`023`: `source_documents.expected_question_count*`, `extracted_questions.classification_verified_*` + stale-clearance trigger, and read-only `STABLE SECURITY INVOKER` reporting RPCs), and Phase 4.2 forward-fix boundary hardening (`024`: DB-side `public.user_roles` role checks via `assert_active_staff_role()` + `source_documents.expected_question_count_pdf_compared` / `attested_*` provenance).
2. **Retention & Archival:**
   - Completed `attempt_events` and historical `user_attempts` older than active retention thresholds can be archived/partitioned by year once table metrics justify partitioning.
   - Account deletion / right-to-erasure workflow (child privacy compliance under India's DPDP Act) must run strictly as a restricted server-side / privileged database procedure (never via a caller-settable PostgreSQL GUC) that validates guardian/user authorization and cascades or irreversibly anonymizes student PII, credentials, sessions, and attempt histories upon verified request.

---

## 7. Open Decisions

| ID | Topic | Status & Provisional Recommendation |
| :--- | :--- | :--- |
| **OD-DB-01** | **Multilingual Storage Shape** | **Open:** Separate `question_translations` table vs. JSONB locale columns on `question_versions`. |
| **OD-DB-02** | **Live Sync Storage Pattern** | **Open:** Upsert individual `attempt_responses` rows during every 10–15s sync vs. updating `responses_snapshot` JSONB on `user_attempts` during the live test and normalizing into `attempt_responses` on submission (to minimize DB row lock churn at 5,000+ concurrent sessions). |
| **OD-DB-03** | **Evaluation Item Storage Shape** | **Open *(Provisional Recommendation)*:** Normalized `attempt_evaluation_items` table (recommended for per-question answer-key audit queries) vs. structured `items` JSONB inside `attempt_evaluations`—either shape must record `question_version_id` and `answer_key_id` / `answer_key_revision` **per evaluated question**. |
| **OD-DB-04** | **Retention of Unused Generated Papers** | **Open *(Provisional Recommendation)*:** Retain `generated_paper_runs` generation audit metadata permanently while applying configurable TTL expiry/cleanup to unstarted, attempt-free generated `test_paper_versions` (`0` linked `user_attempts`). |
