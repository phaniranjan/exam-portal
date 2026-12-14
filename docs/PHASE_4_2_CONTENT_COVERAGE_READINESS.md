# Phase 4.2 — Content Coverage & Readiness

**Status:** Implemented (Application, Domain, API, Migrations 023 & 024, and Admin UI)  
**Target Exams:** `AISSEE`, `JNVST` (`Class 6`, `Class 9`)  
**Predecessors:** Phase 3.0 PDF Ingestion (`013`), Phase 4.1.1 Worker Hardening, Phase 4.1.2 Quality Metrics & Audit Reporting (`022`)

---

## 1. Implementation Status Distinction

- **`[Implemented]`:** Additive Migration `023` (`expected_question_count` provenance on `source_documents`, `classification_verified_*` + stale-clearance trigger on `extracted_questions`, `STABLE SECURITY INVOKER` read-only coverage/detail RPCs, audited write RPCs), pure readiness domain rules (`src/domain/admin/coverageReadiness.ts`), `AdminCoverageService` (`src/application/services/adminCoverageService.ts`), API routes (`/api/admin/coverage/**`, `/api/admin/ingestion/documents/[documentId]/expected-questions`, `/api/admin/ingestion/drafts/[draftId]/verify-classification`), CSV export (`formatContentCoverageCsv` in `src/domain/admin/ingestionReporting.ts`), and `/admin/coverage` UI integration.
- **`[Measured]`:** Domain, service, API, UI, bundle-boundary, and PostgreSQL 16 schema/RLS/trigger tests on sanitized synthetic fixtures.
- **`[Pending / Operational]`:** Populating multi-year real AISSEE & JNVST Class 6/9 official PDF archives, resolving pending near-duplicate candidate dispositions (`OD-ING-04`), and completing four-eyes human sign-off across live archive batches before Phase 5 closed pilot (`OD-ROAD-01`).

---

## 2. Coverage Dimensions & Measurement Semantics

Every metric explicitly distinguishes unavailable/unverified truth from verified measurements instead of manufacturing synthetic zeros:

| State | Meaning |
| :--- | :--- |
| `MEASURED` | Backed directly by persisted verified database values (`expected_question_count`, extracted counts, four-eyes approvals, verified answer keys). |
| `UNMEASURED` | Underlying truth is not yet verified (`source_documents.expected_question_count IS NULL`, unresolved `near_duplicate_candidate_ids`, or manual paper with no linked source PDF for copyright/PDF checks). |
| `PENDING_REVIEW` | Ingestion/extraction succeeded cleanly, awaiting first review, second independent approval, answer-key verification, or classification verification. |
| `BLOCKED` | Hard gate failure (failed/dead-letter ingestion job, missing extracted questions vs. verified count, unresolved `severity = 'error'` issues, answer-key discrepancy, `FOUR_EYES_VIOLATION`, `COPYRIGHT_UNVERIFIED`, rejected/archived paper, or hidden from students). |

Preserved Phase 4.1 duplicate semantics:
- `nearDuplicateCandidates` reports candidate count (`MEASURED`), while `confirmedDuplicates` remains explicitly `{ state: 'UNMEASURED', value: null, reason: 'CANDIDATES_ONLY_UNRESOLVED' }` while candidates remain unresolved.

---

## 3. Nine-Gate Readiness Engine & Eligibility Separation

Implemented server-side in `evaluateCoverageItemReadiness()` (`src/domain/admin/coverageReadiness.ts`):

1. **Source Document Validation:** `EXTRACTED` latest job for linked source PDFs (`QUEUED`/`PROCESSING` -> `PENDING_REVIEW`; `FAILED`/`DEAD_LETTER`/`CANCELLED` -> `BLOCKED`; no source PDF -> `UNMEASURED`).
2. **Extraction Completeness:** Compares `extractedQuestionCount` against human-verified `expectedQuestionCount` (`UNMEASURED` until verified; shortage -> `BLOCKED: MISSING_EXTRACTED_QUESTIONS`).
3. **Extraction Validation Issues:** Blocks on unresolved `severity = 'error'` draft validation entries or unresolved diagram/LaTeX/option/question-number flags.
4. **Answer-Key Verification:** Blocks on `MISSING_CURRENT_ANSWER_KEYS` or `ANSWER_KEY_DISCREPANCY`; keeps drafts without `answer_key_verified_at` in `PENDING_REVIEW` (`UNVERIFIED_ANSWER_KEYS`, never `READY`).
5. **Subject & Topic Classification Verification:** Requires `suggested_subject_id`, `suggested_section_id`, non-empty `suggested_topic_label`, zero taxonomy flags, and independent `classification_verified_at` (`trg_extracted_questions_clear_stale_classification` clears verification automatically on subsequent taxonomy edits).
6. **Required Human Review:** Unlinked ingested PDFs (`targetType = 'source_document'`) always evaluate to `PENDING_REVIEW` (`INGESTION_ONLY_NOT_REVIEWED`) — ingestion completion can never make a paper publishable.
7. **Independent Second Review (Four-Eyes):** Distinguishes `PENDING_FIRST_REVIEW` (`draft`) vs `PENDING_SECOND_REVIEW` (`in_review`) and enforces `prepared_by IS DISTINCT FROM approved_by` across both paper and linked `question_versions`.
8. **Copyright & Source Clearance:** Requires `source_documents.copyright_verified = true` when PDF-backed (`false` -> `BLOCKED: COPYRIGHT_UNVERIFIED`); leaves manual non-seed papers without source PDFs explicitly `UNMEASURED` (`COPYRIGHT_CLEARANCE_UNKNOWN`).
9. **Historical Publication Lifecycle:** Requires `lifecycle_status = 'published'`, `is_published = true`, `is_student_visible = true`, and `>= 1` linked bank question.

**Independent Mock-Pool Eligibility (`mockGeneration`):**
Evaluated per paper's linked bank questions (`question_versions.lifecycle_status = 'published' AND is_mock_eligible = true` + current approved answer key):
- A published historical paper (`historicalPlayback.status = 'READY'`) can still be `ELIGIBLE_PARTIAL` or `NOT_ELIGIBLE` for mock generation when specific `question_versions` have `is_mock_eligible = false`.
- An unpublished historical paper (`draft` / `in_review`) can surface already-published mock-eligible promoted questions (`ELIGIBLE_PARTIAL` / `ELIGIBLE_ALL`) without unlocking historical playback early.

---

## 4. Database Changes (`Migrations 023 & 024`)

- **`supabase/migrations/023_content_coverage_and_readiness.sql` & guarded rollback `023_content_coverage_and_readiness_rollback.sql`:**
  - `public.source_documents`: added `expected_question_count`, `expected_question_count_verified_by`, `expected_question_count_verified_at` (`CHECK` consistency, nullable `NULL` = `UNMEASURED`), plus stale expected-count invalidation triggers.
  - `public.extracted_questions`: added `classification_verified_by`, `classification_verified_at` with four-eyes `CHECK (prepared_by IS DISTINCT FROM classification_verified_by)` and `trg_extracted_questions_clear_stale_classification` trigger.
  - Audited write RPCs (`service_role` only): `admin_set_source_document_expected_questions_tx`, `admin_verify_extracted_classification_tx`.
  - Read-only `STABLE SECURITY INVOKER` reporting RPCs (`service_role` only, zero answer-key columns): `admin_get_content_coverage_raw`, `admin_get_paper_readiness_detail_raw`.
- **`supabase/migrations/024_phase4_2_verification_boundary_hardening.sql` (forward-fix) & guarded rollback `024_phase4_2_verification_boundary_hardening_rollback.sql`:**
  - Added DB-side active staff (`public.profiles`) and assigned role (`public.user_roles`) verification via `public.assert_active_staff_role()` in both Phase 4.2 write RPCs, preserving `service_role`-only execution.
  - Added explicit source-PDF comparison attestation on `public.source_documents` (`expected_question_count_pdf_compared`, `expected_question_count_attested_by`, `expected_question_count_attested_at` + consistency constraint), auditable `sourcePdfCompared` / `attestedBy` / `attestedAt` metadata in `admin_audit_logs`, stale invalidation on PDF/lineage/job changes, and unmeasured/unattested gating in reporting RPCs and `evaluateCoverageItemReadiness()`.

---

## 5. API Contracts

All endpoints require verified staff authentication (`authenticateAdminRequest`), `Cache-Control: no-store`, and `assertSafeCoverageReportPayload()` answer-key/secret leak checks; mutating endpoints also enforce `assertSameOriginForCookieMutation()`.

- `GET /api/admin/coverage`: Filtered, sorted (`year_desc | year_asc | title_asc | readiness_asc`), paginated coverage matrix + overview metrics + year gap summary (`yearsWithNoPapers`, `NO_PAPER`, `NOT_INGESTED`, etc.).
- `GET /api/admin/coverage/export`: Formula-injection-safe CSV export (`escapeCsvCell`, `X-Content-Type-Options: nosniff`).
- `GET /api/admin/coverage/papers/[paperId]?targetType=test_paper|source_document`: Readiness gate breakdown, blockers, linked source docs, bank question eligibility flags, and review/audit timeline.
- `PATCH /api/admin/ingestion/documents/[documentId]/expected-questions`: Audited update of human-verified `expected_question_count` requiring explicit `sourcePdfCompared: true` attestation for numeric counts (`manage_ingestion`, rejects client actor/provenance spoofing fields).
- `POST /api/admin/ingestion/drafts/[draftId]/verify-classification`: Four-eyes independent subject/section/topic classification verification (`review_extracted_questions`).

---

## 6. Known Limitations & Remaining Operational Work

1. **Duplicate Disposition Workflow:** Near-duplicate candidates remain advisory (`CANDIDATES_ONLY_UNRESOLVED`); `confirmedDuplicates` stays `UNMEASURED` until an explicit duplicate-resolution decision (`OD-ING-04`) is introduced.
2. **Operational Archive Ingestion (`Phase 4 Exit Gate`):** Real multi-year AISSEE & JNVST PDF ingestion batches, diagram QA, copyright clearance verification, and human review backlog execution remain operational tasks prior to Phase 5 closed pilot (`OD-ROAD-01`).
