# ADR-006: AI-Assisted Content Ingestion and Mandatory Human Review

**Status:** Proposed  
**Date:** 2026-12-10

---

## Context

Digitizing years of AISSEE and JNVST Class 6 & 9 PDFs (with KaTeX math, multi-question reading passages, and geometric/pattern diagrams) manually is slow and error-prone, while trusting LLM extraction blindly risks wrong math symbols, missing options, or incorrect answer keys.

## Decision

1. **Python + Gemini Extraction Pipeline:** Use an isolated Python worker (`pdf2image`, `google-genai`) to convert PDFs to page images, extract structured JSON matching a strict Pydantic/JSON Schema, validate LaTeX delimiters, and crop diagram bounding boxes.
2. **AI Output & Confidence Scores Are Advisory Only:** Store results in `extracted_questions` with `confidence_score`, `source_page`, and bounding boxes—never directly in published `questions`. **`confidence_score` is strictly an advisory review signal** to help sort/prioritize reviewer queues; Gemini self-reported confidence must never be treated as proof of correctness, and **no confidence threshold can bypass mandatory human review or four-eyes approval**.
3. **Independent Answer-Key Verification & Four-Eyes Publishing:** Content managers and reviewers must independently verify every extracted answer key against the official source (original paper / official answer key) alongside rendered PDF pages before a distinct reviewer approves promotion to immutable `question_versions` + `question_answer_keys`.
4. **Source Preservation & Rights Check:** Retain original PDFs in private object storage and enforce copyright/licensing verification before publication.

*(Exact Gemini sliding-window batching `OD-ING-01`, answer-key CSV import `OD-ING-02`, and advisory review-queue highlighting threshold `OD-ING-03` remain open.)*

## Alternatives Considered

1. **Pure Manual Entry in Admin UI:** Rejected as too slow for full 100–125 question past papers.
2. **Auto-Publish High-Confidence AI Extractions:** Rejected because Gemini confidence scores can be miscalibrated and a single misparsed fraction or swapped option invalidates student exam trust.

## Consequences

- **Positive:** Rapid digitization while preserving academic accuracy, independent answer-key verification, and full audit traceability.
- **Negative:** Requires building a dedicated side-by-side review UI in Phase 4.

## Risks

- Gemini API rate limits, cost spikes on large PDFs, or subtle diagram cropping offsets on multi-column layouts.

## Revisit Conditions

- After Phase 4 ingestion trials with real AISSEE Class 6 & 9 scanned and native PDFs.
