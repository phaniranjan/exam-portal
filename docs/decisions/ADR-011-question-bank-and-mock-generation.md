# ADR-011: Separation of Historical Examination Papers, Central Question Bank, and Reproducible Mock Generation

**Status:** Proposed
**Date:** 2026-12-10

---

## Context

Exam Portal must ingest ~20 years of historical AISSEE and JNVST Class 6 & 9 papers while also enabling configurable mock examinations and targeted practice tests (`FR-025`–`FR-028`). Treating every paper as an isolated, duplicated copy of questions makes cross-year analytics, topic/subtopic practice, and mock generation unmaintainable; conversely, assembling mock papers dynamically on the fly without pinning composition or isolating historical papers risks altering past-year papers, mixing exam/class pools, or silently dropping constraints when eligible questions are scarce.

## Decision

1. **Separate Immutable Historical Papers from the Reusable Central Question Bank:**
   - **Historical Examination Papers (`paper_origin = 'HISTORICAL_OFFICIAL'`):** Published previous-year `test_paper_versions` reproduce the original paper verbatim—pinning exact `question_version_id`s, original question ordering, original options and passages, marks, negative marking, duration, sections, and language presentation (`ADR-009`). Historical papers remain immutable; post-publication fixes create new revisions without silently mutating historical papers or prior student evaluations (`ADR-005`).
   - **Central Approved Question Bank:** Approved, human-verified `question_versions` (with classification metadata: `exam`, `target_class`, `origin_year`, `subject`, `topic`, `subtopic`, `question_type`, `difficulty`, `locale`, and `source_document_id` + `source_page` provenance) are stored once and reused across generated mock/practice papers via `test_paper_questions` without duplicating question content.

2. **Blueprint-Driven, Fail-Closed Mock Paper Generation (`paper_blueprints` + `generated_paper_runs`):**
   - Generate mock examinations using configurable, exam-specific `paper_blueprints` specifying subject/topic/subtopic/difficulty distributions (never hardcoded), total question count, marking rules, duration, language restrictions, option-shuffle rules, and optional recency avoidance.
   - **Strict Pool Isolation:** Selection queries restrict strictly to `approved`/`published` `question_versions` matching `blueprint.exam_id` and `blueprint.target_class` (`AISSEE` != `JNVST`, `Class 6` != `Class 9`) unless an explicitly approved configuration flag (`allow_cross_pool_override`) permits mixing. Unpublished, rejected, and unapproved questions are always excluded, and `UNIQUE (paper_version_id, question_version_id)` prevents duplicates within a paper.
   - **Fail-Closed Shortfall Handling:** If the question bank lacks enough eligible questions to satisfy any requested blueprint bucket, generation **must fail closed** with an explicit shortfall diagnostic rather than silently relaxing constraints.

3. **Reproducibility & Immutability After Publication or Attempt Start:**
   - Every generated `test_paper_version` (`GENERATED_MOCK`) records an immutable `generated_paper_runs` provenance row (`blueprint_id`, `blueprint_version`, `selection_criteria_json`, `random_seed`, `generated_at`) alongside pinned `test_paper_questions`.
   - Once a generated paper is published or an attempt begins (`user_attempts.paper_version_id`), its exact question composition and ordering remain immutable for that attempt (and any per-attempt option shuffle order is pinned on `user_attempts.question_option_orders`).

## Alternatives Considered

1. **Duplicate Question Content Per Mock or Practice Paper:** Rejected because copying stems/options/keys fragments answer-key maintenance, breaks topic analytics, and loses source provenance.
2. **Dynamic On-The-Fly Question Assembly Without Pinned Paper Versions:** Rejected because student attempts and evaluation items (`ADR-005`) could not reliably reproduce exact test composition or option ordering during review.
3. **Best-Effort Silent Relaxation When Question Pool Is Short:** Rejected because silently substituting wrong difficulties, topics, or classes invalidates mock exam accuracy and blueprint fidelity.

## Consequences

- **Positive:** Historical papers remain faithful archival reproductions; central bank questions are reused cleanly with full provenance; generated mocks are deterministic, reproducible, and auditable.
- **Negative:** Requires maintaining clean topic/subtopic/difficulty tags across 20 years of ingested questions so strict blueprints have sufficient eligible pools.

## Risks

- Strict fail-closed blueprints may fail to generate if historical ingestion for a specific subtopic/difficulty bucket is incomplete (mitigated via extraction quality/coverage dashboards in Phase 4 and clear shortfall feedback per `OD-PRD-05`).
- Ephemeral user-initiated generated papers could accumulate in `test_paper_versions` if unused (tracked in `OD-DB-04`).

## Revisit Conditions

- Revisit after Phase 4 ingestion of initial multi-year AISSEE PDFs and Phase 3 blueprint usability testing (`OD-PRD-05`, `OD-PRD-06`, `OD-DB-04`).
