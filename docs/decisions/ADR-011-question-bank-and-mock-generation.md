# ADR-011: Separation of Historical Examination Papers, Central Question Bank, and Reproducible Mock Generation

**Status:** Accepted *(Phase 2.9–3.1 Implemented; Practice Mode & `ADMIN_PREVIEW` Deferred to Later Increments)*
**Date:** 2026-12-13

---

## Context

Exam Portal must ingest ~20 years of historical AISSEE and JNVST Class 6 & 9 papers while also enabling configurable mock examinations and targeted practice tests (`FR-025`–`FR-028`). Treating every paper as an isolated, duplicated copy of questions makes cross-year analytics, topic/subtopic practice, and mock generation unmaintainable; conversely, assembling mock papers dynamically on the fly without pinning composition, isolating immutable version provenance, or separating option display order from canonical answer keys risks corrupting historical reconstructions, silently relaxing blueprint rules, or mis-scoring shuffled options.

## Decision

1. **Separate Immutable Historical Papers from the Reusable Central Question Bank:**
   - **Historical Examination Papers (`paper_origin = 'HISTORICAL_OFFICIAL'`):** Published previous-year `test_paper_versions` reproduce the original paper verbatim—pinning exact `question_version_id`s, original question ordering, original options (`allow_option_shuffle = false`, never shuffled) and passages, marks, negative marking, duration, sections, and language presentation (`ADR-009`). Historical papers remain immutable; post-publication fixes create new revisions without silently mutating historical papers or prior student evaluations (`ADR-005`).
   - **Immutable Question Version Provenance & Classification:** Every `question_versions` record retains an **immutable snapshot** of its provenance (`source_document_id`, `source_page`, `source_bbox`, `origin_year`) and classification metadata (`exam_id`, `target_class`, `subject_id`, `topic_id`, `subtopic_id`, `difficulty`, `question_type`, `locale`). Never rely on mutable parent `questions` metadata to reconstruct historical papers or published mock classifications.
   - **Central Approved Question Bank:** Published `question_versions` are stored once and reused across generated mock/practice papers via `test_paper_questions` without duplicating question content.

2. **Strict Eligibility Separation (`published` vs. `approved` & Admin Preview):**
   - **Student-Facing Mock & Practice Generation:** Selects **exclusively** from `question_versions` with `status = 'published'` (questions that have completed both four-eyes approval and full publication release). Never include `draft`, `in_review`, `rejected`, or unreleased `approved` items.
   - **Admin Preview Generation (Separate Privileged Workflow):** If administrators require previewing generated papers against `approved` (not yet `published`) content prior to release, it runs as an isolated privileged workflow (`paper_origin = 'ADMIN_PREVIEW'`, `is_student_visible = false`, guarded by `RBAC`), which can never be exposed to students or confused with published student mock papers.

3. **Blueprint-Driven, Fail-Closed Mock Generation & Logical Duplicate Prevention:**
   - Generate mock examinations using configurable, exam-specific `paper_blueprints` specifying subject/topic/subtopic/difficulty distributions (never hardcoded), total question count, marking rules, duration, language restrictions, option-shuffle policy, and configurable recency/repeat rules.
   - **Exam & Class Pool Isolation:** Selection queries restrict strictly to `question_versions` matching `blueprint.exam_id` and `blueprint.target_class` (`AISSEE` != `JNVST`, `Class 6` != `Class 9`) unless an explicitly approved configuration flag (`allow_cross_pool_override`) permits mixing.
   - **Logical Duplicate Prevention:** Enforce `UNIQUE (paper_version_id, question_id)` on `test_paper_questions` (alongside `UNIQUE (paper_version_id, question_version_id)`) so two different versions of the same logical `question_id` can never appear in the same paper. Near-duplicate detection across separately ingested questions operates as an ingestion/review and selection safeguard (`OD-ING-04`).
   - **Recency & Repeat Avoidance:** Attempt history retains exact `question_version_id`s, while repeat/recency avoidance operates on **logical `question_id`** by default (so a revised version of a previously attempted question still counts as already seen). Wrong-answer repetition may be explicitly enabled for targeted practice. The recency window remains configurable (no arbitrary permanent default hardcoded).
   - **Fail-Closed Shortfall Handling:** If eligible candidates (after pool, publication, logical-duplicate, or recency filtering) are insufficient for any requested blueprint bucket, generation **must fail closed** with bucket-level shortfall diagnostics rather than silently relaxing constraints.

4. **Paper Lifecycle, Immutability & Option Shuffling Guarantees:**
   - **Lifecycle:** Draft generated papers (`draft`) may be discarded or regenerated (regeneration creates a new `generated_paper_runs` / `test_paper_version`). Publication creates an immutable `published` paper version. Any paper version already `published` or referenced by any `user_attempt` must never be mutated.
   - **Reproducibility Provenance:** Every generated `test_paper_version` (`GENERATED_MOCK`) records `generated_paper_runs` (`blueprint_id`, `blueprint_version`, `selection_criteria_json`, `random_seed`, `generated_at`).
   - **Option Identity & Per-Attempt Order:** Historical papers never shuffle options. Generated mocks shuffle options only when allowed by their blueprint. Every option uses a **stable canonical `option_id`**. At attempt start, `user_attempts.question_option_orders` stores the **exact displayed `option_id` sequence** per question (a random seed alone is not sufficient evidence). Scoring always maps the selected `option_id` to the canonical `question_answer_keys` (never to display position), and Review Mode reconstructs the exact option sequence seen by the candidate.

## Alternatives Considered

1. **Duplicate Question Content Per Mock or Practice Paper:** Rejected because copying stems/options/keys fragments answer-key maintenance, breaks topic analytics, and loses source provenance.
2. **Allow Mutable Parent `questions` Metadata & Reconstruct Option Shuffle from Seed Only:** Rejected because subsequent reclassification would corrupt historical records, and seed-only shuffling breaks if algorithm/list order ever changes.
3. **Treat `approved` Questions as Immediately Eligible for Student Mocks & Silently Relax Shortfalls:** Rejected because unreleased/embargoed content could leak early and silent constraint relaxation invalidates exam blueprints.

## Consequences

- **Positive:** Historical papers remain faithful archival reproductions; option shuffling cannot corrupt scoring or review reconstruction; logical duplicates across versions are blocked deterministically; student mocks only ever use fully published content.
- **Negative:** Requires storing classification snapshots per `question_version` and explicit `question_option_orders` per shuffled attempt.

## Risks

- Strict fail-closed blueprints combined with logical-question recency exclusions may fail to generate if historical ingestion for a specific subtopic/difficulty bucket is incomplete (mitigated via extraction quality/coverage dashboards in Phase 4 and bucket shortfall diagnostics per `OD-PRD-05`).
- Ephemeral unused generated papers accumulating in `test_paper_versions` (addressed via configurable TTL cleanup in `OD-DB-04`).

## Implementation Mapping (`Migrations 012–014`)

- **Historical Papers (`012_historical_paper_management.sql`):** Stored on `test_papers` with `paper_origin = 'HISTORICAL_OFFICIAL'`, immutable once approved/published, with `shuffle_options = false` permanently enforced.
- **Mock Blueprints, Generated Runs & Pinned Composition (`014_mock_test_generation.sql`):**
  - `public.mock_test_blueprints` stores versioned exam/class-isolated mock blueprints (`blueprint_version` incremented on edit so existing mocks remain decoupled).
  - `public.test_papers` (`paper_origin = 'GENERATED_MOCK'`) always starts in `draft` (`is_published = false`) and requires four-eyes approval (`prepared_by IS DISTINCT FROM approved_by`) before publication; once approved/published or linked to any `user_attempts`, composition is strictly immutable.
  - `public.test_paper_questions` pins exact `(paper_id, question_id, question_version_id)` snapshots with `UNIQUE (paper_id, question_id)` blocking cross-version logical duplicates.
  - `public.generated_paper_runs` records every generation attempt (`SUCCEEDED` or `FAILED_SHORTFALL`), random seed, blueprint snapshot, excluded recent `question_id`s, and shortfall diagnostics.
  - `public.user_attempts.question_order` and `public.user_attempts.question_option_orders` persist attempt-specific question and canonical option sequences atomically inside `start_or_resume_attempt_tx` and freeze them via `guard_user_attempts_lifecycle()`. Scoring evaluates canonical `option_id` against `question_answer_keys` and persists `question_version_id` on `attempt_evaluation_items`.

## Revisit Conditions

- Revisit after Phase 4 ingestion of initial multi-year AISSEE PDFs and Phase 3 blueprint usability testing (`OD-PRD-05`, `OD-PRD-06`, `OD-ING-04`, `OD-DB-04`).
