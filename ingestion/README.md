# Exam Portal — Asynchronous PDF Ingestion Worker (`/ingestion`)

Standalone Python 3 worker (`ADR-001`, `ADR-006`, `ADR-007`) that drains `public.ingestion_jobs` via `FOR UPDATE SKIP LOCKED`, renders PDF pages (`pdf2image`), extracts structured single-choice MCQs + bounding boxes using the official `google-genai` SDK (`gemini-3.8-flash`), crops diagram images (`Pillow`), validates KaTeX delimiters & options, and persists untrusted `PENDING` drafts into `public.extracted_questions`.

> AI-extracted output and confidence scores are **advisory only** and NEVER auto-publish questions or answer keys.

## Running Locally (WSL)

```bash
cd ingestion
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
pytest
```
