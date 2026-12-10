# Content Ingestion & Publishing Design — Exam Portal

**Version:** 1.2
**Status:** Draft for Review
**Scope:** Bulk Historical PDF Management (20+ Years), Python/Gemini Worker, Classification & Quality Management, Human Review & Four-Eyes Publishing

---

## 1. Objectives & Design Principles

1. **Zero Auto-Publication (`FR-018`):** AI-extracted output is untrusted draft data. No extracted question, classification, diagram, or answer key ever becomes visible to students without mandatory human verification and four-eyes approval.
2. **Advisory Confidence & Classification Signals Only:** Extraction `confidence_score` values and AI-suggested `subject`/`topic`/`difficulty` tags are **advisory review signals** to assist and prioritize reviewers. Gemini self-reported confidence is **never** proof of correctness, and **no confidence threshold can bypass mandatory human review or four-eyes approval**.
3. **Independent Answer-Key Verification:** Every extracted answer key must be independently verified by human reviewers against the official source (original question paper / official answer key) before approval.
4. **20-Year Historical Archive Diversity:** Historical AISSEE and JNVST PDFs span ~20 years and vary widely across digitally generated PDFs, multi-column scans, degraded print quality, and regional/bilingual formats. The pipeline must never assume uniform PDF layout or scan quality.
5. **Asynchronous Processing & Partial Batch Resilience (`ADR-007`):** Bulk PDF rasterization, OCR/AI inference, and image cropping run in isolated Python workers via a durable job queue. One corrupt or failed PDF must never abort other documents in an upload batch.
6. **Full Provenance & Traceability (`FR-017`, `SEC-009`):** Preserve original PDFs, SHA-256 hashes, batch/job history, raw Gemini JSON, rendered page images, page numbers, bounding-box coordinates, validation errors, human edits, copyright verification, and reviewer approval history.

---

## 2. End-to-End Bulk Ingestion & Quality Workflow

```mermaid
flowchart TB
    Upload["Content Manager uploads PDF Batch + Metadata (Exam, Class, Year, Rights)"] --> ValidateFiles["Validate PDFs + SHA-256 Duplicate Check"]
    ValidateFiles --> CreateBatch["Create ingestion_batch + source_documents + ingestion_jobs (QUEUED)"]
    CreateBatch --> Worker["Python Worker claims individual ingestion_job"]
    Worker --> Render["pdf2image: Render pages (Digital & Scanned/OCR paths)"]
    Render --> Gemini["Gemini API (google-genai): Structured JSON + Advisory Tags"]
    Gemini --> Validate["Pydantic / JSON Schema + LaTeX + Options + Near-Duplicate Checks"]
    Validate --> Crop["Crop diagrams -> Object Storage"]
    Crop --> Drafts["Save extracted_questions + validation_errors + advisory confidence -> EXTRACTED"]
    Worker -->|"Transient Error"| Retry["Exponential Backoff Retry -> FAILED / DEAD_LETTER"]
    Drafts --> Dashboard["Extraction Quality Dashboard & Prioritized Review Queue"]
    Retry --> ManualFallback["Manual Correction / Re-upload Fallback Workflow"]
    Dashboard --> Review["Mandatory Human Review: Side-by-Side PDF, Classification & Answer-Key Check"]
    ManualFallback --> Review
    Review -->|"Reject / Fix"| Edit["Content Manager edits draft"]
    Edit --> Review
    Review -->|"Four-Eyes Approve (preparer != reviewer) + Rights Checked"| Publish["Promote to immutable question_versions + question_answer_keys + test_paper_versions"]
```

---

## 3. Bulk Upload, Source PDF Validation & Rights (`SEC-008`, `FR-020`)

- **Bulk & Single Upload Controls:** Admin UI supports uploading either a single paper or a multi-file batch spanning multiple historical years (creating one `ingestion_batch` linking multiple `source_documents` and per-document `ingestion_jobs`). Requests use scoped signed upload URLs issued after application-layer `RBAC` verification (`content_manager` or `admin`).
- **Pre-Processing PDF Validation:** Verify `.pdf` extension, `application/pdf` MIME type, `%PDF-` magic bytes, non-zero readable page count, page-count ceiling, and max file size.
- **Checksum & Duplicate PDF Detection:** Compute SHA-256 checksum on upload (`source_documents.sha256_checksum`). Exact duplicate PDFs are detected immediately and blocked from creating redundant extraction jobs unless an administrator explicitly forces a new extraction revision.
- **Document Provenance Metadata:** Each `source_document` captures `exam_id` (`AISSEE` / `JNVST`), `target_class` (`6` / `9`), `year`, `pdf_kind` (`DIGITAL | SCANNED | MIXED | UNKNOWN`), source attribution, and `copyright_verified` flag (enforced before publication).

---

## 4. Python Worker Architecture, Retries & Batch Resilience (`/ingestion`)

- **Runtime:** Python 3 (`pdf2image`, `Pillow`, `google-genai`, `psycopg2-binary` / SQLAlchemy, `pydantic`) packaged independently from Next.js inside the existing modular-monolith + async worker architecture (`ADR-001`, `ADR-006`).
- **Individual-Document Isolation:** A bulk upload creates one `ingestion_batch` and independent `ingestion_jobs` per PDF. Workers claim jobs atomically (`QUEUED -> PROCESSING`), tracking batch-level progress (`queued`, `processing`, `extracted`, `failed`) alongside individual document state.
- **Digital vs. Scanned PDF Processing:**
  1. Render every page to high-DPI PNG (`pdf2image`) and store private review page images in Object Storage so reviewers always inspect the exact source page regardless of digital vs. scanned origin.
  2. For digitally generated PDFs, extract layout/text hints where clean while still sending page images to Gemini multimodal structured extraction so equations, tables, and figures are not mangled by raw text extraction.
  3. For scanned PDFs (skewed, noisy, multi-column historical papers), run image preprocessing/OCR assistance alongside Gemini vision extraction and flag low-legibility pages for heightened reviewer inspection.
  4. Use overlapping page windows/batches for comprehension passages or multi-part questions spanning page breaks.
- **Retry, Partial Batch Failure & Manual Fallback:**
  - Transient Gemini rate limits (`429`) or network timeouts retry per document with exponential backoff + jitter up to `N` attempts without disturbing completed documents in the batch.
  - Corrupt PDFs, unreadable scans, or persistent schema failures transition the specific job to `FAILED` / `DEAD_LETTER` with full diagnostic logs and partial-batch summary, allowing content managers to re-upload a cleaner scan or use the manual question-entry fallback workflow.

---

## 5. Extraction Details: Math, Diagrams, Passages & Multilingual

- **Mathematical Expressions:** Prompt and schema instruct Gemini to emit standard KaTeX-compatible LaTeX (`$...$` inline, `$$...$$` display). Deterministic post-processor validates balanced `$` delimiters, balanced braces `{}`, and KaTeX syntax compatibility, flagging failures (`INVALID_LATEX`).
- **Diagrams & Figures:** Gemini outputs normalized `[ymin, xmin, ymax, xmax]` bounding boxes (0–1000 scale) for any figure/diagram in the question stem, options, or explanation; worker crops with padding and saves `cropped_diagram_path`. Malformed boxes or failed crops raise `NEEDS_DIAGRAM_REVIEW`.
- **Shared Reading Passages:** Worker detects comprehension headers (e.g., *"Read the passage and answer Q4–Q8"*), creates a draft passage record, and links `extracted_questions` to that passage.
- **Official Answer Keys:** Supports uploading a separate official answer-key PDF/CSV or extracting an appended key table at the end of the paper, matching by `question_number` and flagging missing keys or mismatches (`MISSING_ANSWER_KEY`) for mandatory human verification.
- **Multilingual Extraction (`[Future]`, `ADR-009`):** For papers configured as `REGIONAL_ONLY` or `BILINGUAL` (AISSEE/JNVST), extract localized `en` and regional/Hindi (`hi`) blocks per question, preserve Unicode script text cleanly, and align question numbers across language columns.

---

## 6. Classification, Validation, Duplicate Detection & Quality Dashboard

### 6.1 Question Classification Model (Advisory AI Suggestions + Human Verification)
During extraction, Gemini suggests advisory classification metadata aligned to the central taxonomy (`subject`, `topic`, `subtopic`, `difficulty`, `question_type`), while `exam`, `target_class`, `year`, `locale`, `source_document_id`, and `source_page` come from verified document provenance. **All AI-suggested classifications require human verification** during review before promotion to `questions` / `question_versions`.

### 6.2 Validation & Near-Duplicate Detection
Every extracted record is stored with both `raw_extraction_json` and normalized fields, passing a strict **Pydantic / JSON Schema** validator that detects and records structured `validation_errors` / `extraction_flags`:
- Sequential `question_number` continuity (detecting skipped or duplicated numbers within the paper).
- Incomplete stems (`INCOMPLETE_STEM`) or missing/malformed options (`MISSING_OPTIONS` when expected `A`–`D` options are absent or empty).
- Invalid `correct_option` syntax or missing official answer key (`MISSING_ANSWER_KEY`).
- Invalid LaTeX math syntax (`INVALID_LATEX`) or uncropped/malformed diagram references (`NEEDS_DIAGRAM_REVIEW`).
- **Duplicate & Near-Duplicate Detection:** Computes normalized `text_fingerprint` (and optional text similarity comparison) against existing `question_versions` in the same `exam_id` and `target_class`, flagging `NEAR_DUPLICATE` candidates so reviewers can decide whether the extracted item is an intentional historical paper occurrence (kept in that historical paper) or redundant for standalone mock-bank reuse.

### 6.3 Advisory Confidence & Extraction Quality Dashboards
- **Advisory Confidence (`0.0–1.0`):** Combines deterministic validation outcomes (schema, LaTeX, options, diagrams) and model uncertainty strictly to **sort and highlight** review queues (e.g., surfacing flagged items `< 0.85` first). **Confidence scores never prove correctness and never auto-approve or skip human review.**
- **Quality Dashboards & Review Queues:** Admin UI provides batch-level and paper-level quality views showing total extracted questions, counts of `MISSING_OPTIONS`, `INVALID_LATEX`, `NEEDS_DIAGRAM_REVIEW`, `MISSING_ANSWER_KEY`, `NEAR_DUPLICATE`, and failed jobs, routing unresolved items into prioritized human review or manual correction queues.

---

## 7. Human Review, Four-Eyes Approval & Publishing

1. **Side-by-Side Review & Independent Verification:** Reviewer views the source PDF page on the left and the rendered draft on the right (live KaTeX, cropped diagram, passage, suggested subject/topic/subtopic/difficulty, answer key, and explanation), independently verifying every question, option, classification, and answer key against the official source.
2. **Correction & Audit Trail:** Every manual edit or fallback entry records `actor_id`, field diff, and timestamp in `content_review_history`.
3. **Four-Eyes Publication Rule (`FR-018`):**
   - `prepared_by` (uploader / last editor preparing draft for sign-off) **cannot** equal `approved_by`.
   - Enforced in both application service and SQL constraint (`CHECK (prepared_by IS DISTINCT FROM approved_by)`).
4. **Immutable Versioning (`ADR-005`, `ADR-011`):**
   - Publishing a historical paper atomically creates immutable `question_versions`, `question_answer_keys` (revision `1`), and an immutable `test_paper_version` (`paper_origin = 'HISTORICAL_OFFICIAL'`) preserving exact original ordering, options, passages, marks, duration, and language presentation, while making approved questions available in the central question bank with full source provenance.
   - Post-publish answer-key fixes create a new approved `question_answer_keys` revision without silently altering historical evaluations (`OD-PRD-03`).

---

## 8. Open Decisions

| ID | Topic | Decision Needed |
| :--- | :--- | :--- |
| **OD-ING-01** | **Gemini Model & Batching Strategy** | Page-by-page vs. 2–3-page sliding window batching to handle cross-page passages and questions cleanly within token/latency budgets. |
| **OD-ING-02** | **Answer-Key-Only Upload Flow** | Support CSV/JSON official NTA answer-key import alongside PDF key extraction in Phase 4. |
| **OD-ING-03** | **Advisory Review-Queue Highlighting Threshold** | Exact advisory `confidence_score` threshold (`0.80` vs `0.85`) used to sort/highlight high-priority items in the reviewer UI (never used to bypass human review). |
| **OD-ING-04** | **Near-Duplicate Similarity Method** | Exact normalized text hash + trigram (`pg_trgm`) similarity vs. optional embedding similarity for flagging near-duplicate historical questions during Phase 4. |
