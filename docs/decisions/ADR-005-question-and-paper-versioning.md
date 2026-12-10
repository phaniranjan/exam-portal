# ADR-005: Question, Paper and Evaluation Versioning Strategy

**Status:** Proposed  
**Date:** 2026-12-10

---

## Context

If a published question, diagram, or answer key is edited in place (as permitted in the `supabase/migrations/001_initial_schema.sql` baseline), historical `user_attempts` and evaluation scores become inconsistent with the question version the student actually saw. Furthermore, silently overwriting an evaluation score after an answer-key fix destroys auditability.

## Decision

1. **Immutable Published Versions:** Introduce `question_versions` and `test_paper_versions`. Once `status = 'published'`, content is immutable; edits create a new version.
2. **Exact Version Pinning:** `test_paper_questions` pins exact `question_version_id` records for each `paper_version_id`, and `user_attempts` references `paper_version_id`.
3. **Approved Answer-Key Revisions (No Automatic Historical Mutation):** Answer-key corrections create a new approved revision in `question_answer_keys` (`revision_number + 1`) subject to four-eyes approval (`prepared_by <> approved_by`). **A corrected answer key must NOT automatically trigger historical re-evaluation** without an explicitly approved re-evaluation policy (`OD-PRD-03`).
4. **Evaluation Revision History (`attempt_evaluations` & `attempt_evaluation_items`):** Original evaluation results are always preserved. Initial evaluation writes `evaluation_revision = 1` (`is_current = true`), and any policy-approved re-evaluation creates a **new evaluation revision** (`evaluation_revision + 1`, `supersedes_evaluation_id`, `evaluation_reason = 'ANSWER_KEY_REVISION'`). Each evaluation item in `attempt_evaluation_items` records the exact `question_version_id` and `answer_key_id` / `answer_key_revision` **per evaluated question**, ensuring complete traceability when papers reuse questions or a correction affects only a single question.
5. **Four-Eyes Approval:** Publication requires `prepared_by <> approved_by` enforced in both application code and SQL constraints.

*(Exact historical re-evaluation scope `OD-PRD-03`, evaluation item storage granularity `OD-DB-03`, and multilingual table vs. JSONB shape `OD-DB-01` remain open.)*

## Alternatives Considered

1. **In-Place Updates on `questions`, `test_papers`, or `attempt_evaluations`:** Rejected because silent edits corrupt historical student reviews, score audit trails, and dispute resolution.
2. **Deep-Copy All Questions Per Paper:** Rejected because reusing questions across mock tests/practice sets becomes impossible without duplicating data.

## Consequences

- **Positive:** Historical attempts and evaluations remain 100% reproducible; published paper payloads can be safely cached indefinitely by `paper_version_id`.
- **Negative:** Slightly more complex join queries and admin UX when publishing revisions or displaying revised score history.

## Risks

- Confusion for admins or students if draft vs. published versions or original vs. revised evaluation scores are not clearly surfaced in the UI.

## Revisit Conditions

- Upon finalizing the post-publication answer-key re-evaluation policy (`OD-PRD-03`), evaluation item granularity (`OD-DB-03`), and multilingual storage format (`OD-DB-01`).
