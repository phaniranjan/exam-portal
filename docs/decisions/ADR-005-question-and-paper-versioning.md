# ADR-005: Question and Paper Versioning Strategy

**Status:** Proposed  
**Date:** 2026-12-10

---

## Context

If a published question, diagram, or answer key is edited in place (as permitted in the `001_initial_schema.sql` baseline), historical `user_attempts` and `attempt_results` become inconsistent with the question version the student actually saw.

## Decision

1. **Immutable Published Versions:** Introduce `question_versions` and `test_paper_versions`. Once `status = 'published'`, content is immutable; edits create a new version.
2. **Exact Version Pinning:** `test_paper_questions` pins exact `question_version_id` records for each `paper_version_id`, and `user_attempts` references `paper_version_id`.
3. **Answer-Key Revisions & Audited Re-evaluation:** Answer-key fixes increment a key revision requiring review approval, paired with an explicit re-evaluation workflow recording audit logs.
4. **Four-Eyes Approval:** Publication requires `prepared_by <> approved_by` enforced in both application code and SQL constraints.

*(Exact historical re-evaluation scope `OD-PRD-03` and multilingual table vs. JSONB shape `OD-DB-01` remain open.)*

## Alternatives Considered

1. **In-Place Updates on `questions` / `test_papers`:** Rejected because silent edits corrupt historical student reviews and scores.
2. **Deep-Copy All Questions Per Paper:** Rejected because reusing questions across mock tests/practice sets becomes impossible without duplicating data.

## Consequences

- **Positive:** Historical attempts remain 100% reproducible; published paper payloads can be safely cached indefinitely by `paper_version_id`.
- **Negative:** Slightly more complex join queries and admin UX when publishing revisions.

## Risks

- Confusion for admins if draft vs. published versions are not clearly surfaced in the Admin Portal.

## Revisit Conditions

- Upon finalizing the post-publication answer-key re-evaluation policy (`OD-PRD-03`) and multilingual storage format (`OD-DB-01`).
