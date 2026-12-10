# ADR-009: Multilingual Support and Per-Paper Language Configuration

**Status:** Proposed  
**Date:** 2026-12-10

---

## Context

Entrance examinations such as AISSEE and JNVST are conducted in English, Hindi, and regional languages depending on exam category, class, and medium selection. While initial MVP 1.0 content may launch primarily in English (`OD-PRD-04`), hardcoding an English-only UI or global language toggle would violate official exam rules and fragment answer state. Moreover, students must only be allowed to choose from languages officially permitted by the specific examination/paper, and that choice must stay fixed with their attempt.

## Decision

1. **Distinguish Exam-Permitted Languages from Student Display Preference:**
   - **Official Exam Configuration (`test_paper_versions`):** Each paper version defines the officially permitted languages (`permitted_locales`, e.g., `['en', 'hi']`) and allowed `language_mode` (`ENGLISH_ONLY | REGIONAL_ONLY | BILINGUAL`) subject to official examination rules.
   - **Student Selection (`user_attempts`):** At attempt creation (`POST /api/attempts`), the student selects from the paper's permitted languages/modes (validated server-side so a student **cannot** select any language the examination does not permit). The selected `selected_locale` / `display_language_mode` is **persisted on the attempt record** and retained across refreshes, resume, and `/results/[attemptId]` review.
2. **Agreed Question Presentation Modes:**
   - **`ENGLISH_ONLY`:** Displays English stem, passage, and options.
   - **`REGIONAL_ONLY`:** Displays the selected regional language stem, passage, and options.
   - **`BILINGUAL`:** Displays **English and the selected regional language together simultaneously within the same question** (preferentially stacked vertically on mobile viewports), with **one set of options** (displaying both language texts inside each option where applicable) and **one answer selection** per question.
3. **Section-Level Rule Override:** Language-proficiency sections (e.g., English Language or Hindi Language comprehension) remain pinned to their tested language per official exam rules rather than being translated by paper-wide bilingual display.
4. **Multilingual-Ready Data Model & KaTeX Compatibility:** Store UTF-8 localized stems, options, and passages (`en`, `hi`, future regional locales) without requiring future schema rewrites, ensuring `MathText` cleanly separates KaTeX math delimiters from localized Unicode scripts (e.g., Devanagari Hindi).

*(Whether Hindi/bilingual papers are included in MVP 1.0 or deferred to Phase 7 remains open under `OD-PRD-04`; dedicated translation tables vs. JSONB locale columns remains open under `OD-DB-01`.)*

## Alternatives Considered

1. **Global Portal Language Toggle / Dual Answer Sets:** Rejected because exams specify strict permitted languages per paper/medium, bilingual exams require seeing both languages simultaneously for the same question with a single answer selection, and language-comprehension sections are never translated.
2. **English-Only Schema Until Phase 7:** Rejected because retrofitting `locale` keys across `question_versions`, `passages`, `user_attempts`, and `extracted_questions` later causes breaking migrations and ingestion rewrites.

## Consequences

- **Positive:** Matches real Indian entrance-exam presentation rules, prevents invalid language selection, preserves exact attempt display context during resume and review, and avoids duplicate options/responses in bilingual mode.
- **Negative:** Requires content reviewers to verify each localized variant, and bilingual simultaneous display increases vertical scroll height on mobile screens.

## Risks

- Bilingual stems and options increasing payload size or mobile scrolling fatigue (mitigated by vertical mobile stacking, clean typography, and `< 1 MB` compressed payload budget `NFR-003`).

## Revisit Conditions

- Upon resolving `OD-PRD-04` (MVP 1.0 vs. Phase 7 language rollout) and `OD-DB-01` (translation table vs. JSONB schema).
