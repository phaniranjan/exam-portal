# Content Ingestion & Publishing Design — Exam Portal

**Version:** 1.1  
**Status:** Draft for Review  
**Scope:** Source PDF Management, Python/Gemini Worker, Validation, Human Review & Four-Eyes Publishing

---

## 1. Objectives & Design Principles

1. **Zero Auto-Publication (`FR-018`):** AI-extracted output is untrusted draft data. No extracted question, diagram, or answer key ever becomes visible to students without mandatory human verification and four-eyes approval.
2. **Advisory Confidence Signals Only:** Extraction `confidence_score` values are **advisory review signals** to prioritize reviewer attention. Gemini self-reported confidence is **never** proof of correctness, and **no confidence threshold can bypass mandatory human review or four-eyes approval**.
3. **Independent Answer-Key Verification:** Every extracted answer key must be independently verified by human reviewers against the official source (original question paper / official answer key) before approval.
4. **Asynchronous Processing (`ADR-007`):** PDF rasterization, AI inference, and image cropping run in isolated Python workers via a durable job queue, keeping the Next.js admin UI responsive.
5. **Full Traceability (`FR-017`, `SEC-009`):** Preserve the original PDF, SHA-256 hash, raw Gemini output, rendered page image, bounding-box coordinates, human edits, copyright verification, and reviewer approval history.

---

## 2. End-to-End Ingestion Workflow

```mermaid
flowchart TB
    Upload["Content Manager uploads PDF + Rights Metadata"] --> StorePDF["Store private PDF in Object Storage + Create source_document"]
    StorePDF --> Enqueue["Create ingestion_job (QUEUED)"]
    Enqueue --> Worker["Python Worker picks up job"]
    Worker --> Render["pdf2image: Render pages + compute layout"]
    Render --> Gemini["Gemini API (google-genai): Structured JSON extraction"]
    Gemini --> Validate["Pydantic / JSON Schema + Duplicate + LaTeX Validation"]
    Validate --> Crop["Crop diagrams -> Object Storage"]
    Crop --> Drafts["Save extracted_questions + advisory confidence_score -> EXTRACTED"]
    Drafts --> Review["Mandatory Human Review: Side-by-Side PDF & Answer-Key Verification"]
    Review -->|"Reject / Request Fix"| Edit["Content Manager edits draft"]
    Edit --> Review
    Review -->|"Four-Eyes Approve (preparer != reviewer) + Rights Checked"| Publish["Promote to immutable question_versions + question_answer_keys + test_paper_versions"]
```

---

## 3. Source PDF Upload, Rights & Validation (`SEC-008`, `FR-020`)

- **Upload Controls:** Admin UI requests a scoped upload URL from Next.js API (`RBAC`: `content_manager` or `admin` verified at application layer prior to `service_role` storage signing).
- **File Validation:** Verify `.pdf` extension, `application/pdf` MIME type, `%PDF-` magic bytes, page count limits, and max file size; compute SHA-256 checksum to detect duplicate uploads of the same paper.
- **Copyright & Licensing Gate:** Upload metadata requires selecting source provenance (e.g., official public question paper, licensed publisher content, original authored mock) and `copyright_verified` flag before publication is permitted.

---

## 4. Python Worker Architecture (`/ingestion`)

- **Runtime:** Python 3 (`pdf2image`, `Pillow`, `google-genai`, `psycopg2-binary` / SQLAlchemy, `pydantic`) packaged independently from Next.js.
- **Processing Steps:**
  1. Claim `ingestion_job` atomically from queue/DB (`QUEUED -> PROCESSING`), updating heartbeat.
  2. Download PDF from private object storage and convert pages to high-DPI PNGs (`pdf2image`), storing review page images privately in object storage.
  3. Send page images (with overlapping context or page-range batches to handle questions/passages spanning page breaks) to Gemini (`google-genai`) with a strict structured output schema.
  4. Crop detected diagram regions (`bbox` coordinates) and upload diagram assets to object storage.
  5. Run deterministic validation and duplicate detection, record an advisory `confidence_score`, and write rows to `extracted_questions` (`EXTRACTED`).
- **Retry & Dead-Letter Handling:** Transient Gemini API rate limits (`429`) or network errors retry with exponential backoff + jitter up to `N` attempts; deterministic schema/corrupt-PDF failures transition to `FAILED` / `DEAD_LETTER` with diagnostic logs visible in the Admin Ingestion dashboard.

---

## 5. Extraction Details: Math, Diagrams, Passages & Multilingual

- **Mathematical Expressions:** Prompt and schema instruct Gemini to emit standard KaTeX-compatible LaTeX (`$...$` inline, `$$...$$` display). Deterministic post-processor checks balanced `$` delimiters, balanced braces `{}`, and runs a KaTeX syntax check before storing.
- **Diagrams & Figures:** Gemini outputs normalized `[ymin, xmin, ymax, xmax]` bounding boxes (0–1000 scale) for any figure/diagram in the question stem, options, or explanation; worker crops with padding and saves `cropped_diagram_path`. If a diagram fails cropping or bounding boxes look malformed, the item is flagged `NEEDS_DIAGRAM_REVIEW`.
- **Shared Reading Passages:** Worker detects comprehension headers (e.g., *"Read the passage and answer Q4–Q8"*), creates a draft passage record, and links `extracted_questions` to that passage.
- **Official Answer Keys:** Supports uploading a separate official answer-key PDF/CSV or extracting an appended key table at the end of the paper, matching by `question_number` and flagging mismatches for mandatory human verification.
- **OCR & Multilingual (`[Future]`, `ADR-009`):** For papers configured as `REGIONAL_ONLY` or `BILINGUAL` (AISSEE/JNVST), extract localized `en` and regional/Hindi (`hi`) blocks per question, preserve Unicode script text cleanly, and align question numbers across language columns.

---

## 6. Validation, Advisory Confidence & Duplicate Detection

Every extracted record passes a strict **Pydantic / JSON Schema** validator checking:
- Sequential `question_number` continuity (detecting skipped or duplicated numbers).
- Presence of non-empty stem and expected options (`A`–`D` for single-choice MCQ).
- Valid `correct_option` syntax matching available options (still requiring independent source verification).
- Balanced LaTeX math delimiters and valid KaTeX parse.
- Duplicate detection via normalized text similarity / hash against existing `question_versions` in the same exam & class.
- **Advisory Confidence Scoring (`0.0–1.0`):** Combines deterministic schema warnings, LaTeX check pass/fail, diagram-box validity, and model uncertainty signals strictly to **sort and visually prioritize** items in the review queue (e.g., highlighting items `< 0.85` first). **Confidence scores never prove correctness and never auto-approve or skip human review.**

---

## 7. Human Review, Four-Eyes Approval & Publishing

1. **Side-by-Side Review & Answer-Key Verification:** Reviewer views the source PDF page on the left and the rendered question (live KaTeX + cropped diagram + passage + answer key + explanation) on the right, independently verifying every extracted option and answer key against the official source.
2. **Correction & Audit Trail:** Every manual edit records `actor_id`, field diff, and timestamp in `content_review_history`.
3. **Four-Eyes Publication Rule (`FR-018`):**
   - `prepared_by` (uploader / last editor preparing draft for sign-off) **cannot** equal `approved_by`.
   - Enforced in both application service and SQL constraint (`CHECK (prepared_by IS DISTINCT FROM approved_by)`).
4. **Immutable Versioning (`ADR-005`):** Approval atomically creates immutable `question_versions` + `question_answer_keys` (revision `1`) + `test_paper_versions` rows. Post-publish answer-key fixes create a new approved `question_answer_keys` revision and trigger an audited new `attempt_evaluations` revision without overwriting historical scores.

---

## 8. Open Decisions

| ID | Topic | Decision Needed |
| :--- | :--- | :--- |
| **OD-ING-01** | **Gemini Model & Batching Strategy** | Page-by-page vs. 2–3-page sliding window batching to handle cross-page passages and questions cleanly within token/latency budgets. |
| **OD-ING-02** | **Answer-Key-Only Upload Flow** | Support CSV/JSON official NTA answer-key import alongside PDF key extraction in Phase 4. |
| **OD-ING-03** | **Advisory Review-Queue Highlighting Threshold** | Exact advisory `confidence_score` threshold (`0.80` vs `0.85`) used to sort/highlight high-priority items in the reviewer UI (never used to bypass human review). |
