# ADR-009: Multilingual Support and Per-Paper Language Configuration

**Status:** Proposed  
**Date:** 2026-12-10

---

## Context

Entrance examinations such as AISSEE and JNVST are conducted in English, Hindi, and regional languages depending on exam category, class, and medium selection. While initial MVP 1.0 content may launch primarily in English (`OD-PRD-04`), hardcoding an English-only UI or global language setting would break official exam presentation rules where papers may be strictly English-only, strictly regional-language-only, or bilingual side-by-side/toggleable—while Language-section questions (e.g., English Comprehension vs. Hindi Comprehension) must remain in their tested language.

## Decision

1. **Per-Paper Configurable Language Mode:** Configure language display **per paper version** (`test_paper_versions.language_mode`: `ENGLISH_ONLY | REGIONAL_ONLY | BILINGUAL`) alongside `default_locale` and `supported_locales`, subject to official examination rules.
2. **Section-Level Rule Override:** Language-specific test sections (such as English Language or Hindi Language comprehension) pin their section locale per official exam rules so a bilingual paper toggle does not translate language-proficiency passages out of their tested language.
3. **Multilingual-Ready Data Model:** Store UTF-8 localized stems, options, and passages (supporting `en`, `hi`, and future regional locales) cleanly without requiring schema rewrites when expanding languages in Phase 7.
4. **KaTeX + Unicode Interoperability:** Ensure `MathText` cleanly separates LaTeX math delimiters from localized Unicode scripts (e.g., Devanagari Hindi).

*(Whether Hindi/bilingual papers are included in MVP 1.0 or deferred to Phase 7 remains open under `OD-PRD-04`; dedicated translation tables vs. JSONB locale columns remains open under `OD-DB-01`.)*

## Alternatives Considered

1. **Global Portal Language Switch Only:** Rejected because individual exam papers follow distinct official language rules (some bilingual, some single-medium, and language-comprehension sections are never translated).
2. **English-Only Schema Until Phase 7:** Rejected because retrofitting `locale` keys across `question_versions`, `passages`, and `extracted_questions` later causes breaking migrations and ingestion rewrites.

## Consequences

- **Positive:** Supports English-only, regional-only, and bilingual papers cleanly from a single schema while respecting official exam rules.
- **Negative:** Requires content reviewers to verify each localized variant (and ingestion pipelines to align multilingual columns cleanly).

## Risks

- Side-by-side bilingual stems increasing payload size or mobile screen crowding (mitigated via compact locale JSON/toggle and `< 1 MB` compressed payload budget `NFR-003`).

## Revisit Conditions

- Upon resolving `OD-PRD-04` (MVP 1.0 vs. Phase 7 language rollout) and `OD-DB-01` (translation table vs. JSONB schema).
