import hashlib
import io
import pytest
from PIL import Image, ImageDraw

from worker.config import WorkerSettings
from worker.schemas import (
    DiagramBoundingBox,
    ExtractedQuestionPayload,
    PageExtractionResult,
)
from worker.validators import (
    InvalidPdfArtifactError,
    aggregate_document_pdf_kind,
    assess_page_scan_legibility,
    compute_text_fingerprint,
    crop_diagram_image,
    evaluate_advisory_taxonomy,
    infer_conservative_page_pdf_kind,
    validate_and_flag_question,
    validate_cropped_diagram_bytes,
    validate_document_drafts,
    validate_latex_delimiters,
    validate_latex_expressions,
    validate_pdf_bytes,
)


def test_config_rejects_deprecated_gemini_models(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql://localhost/test")
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "srv-key")
    monkeypatch.setenv("GEMINI_API_KEY", "gem-key")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-2.5-flash")

    with pytest.raises(ValueError, match="Deprecated Gemini model"):
        WorkerSettings.from_env()


def test_pdf_bytes_magic_and_sha256_validation() -> None:
    sample = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF"
    sha = hashlib.sha256(sample).hexdigest()

    assert validate_pdf_bytes(sample, expected_sha256=sha) == sha

    with pytest.raises(InvalidPdfArtifactError, match="magic"):
        validate_pdf_bytes(b"<html>not pdf</html>")

    with pytest.raises(InvalidPdfArtifactError, match="checksum mismatch"):
        validate_pdf_bytes(sample, expected_sha256="0" * 64)


def test_latex_options_confidence_cap_and_diagram_cropping() -> None:
    assert validate_latex_delimiters(r"Solve $\frac{1}{2} + \frac{1}{4}$.") == []
    assert "UNBALANCED_MATH_DELIMITERS" in validate_latex_delimiters(r"Broken $\frac{1}{2}")
    assert "UNBALANCED_LATEX_BRACES" in validate_latex_delimiters(r"Broken $\frac{1}{2$")

    flagged_item = ExtractedQuestionPayload(
        question_number=1,
        question_text=r"Evaluate $\frac{1}{2$",
        options={"A": "1", "B": "", "C": "3", "D": "4"},
        suggested_correct_option=None,
        confidence_score=0.98,
        has_diagram=True,
        diagram_bbox=None,
    )
    flags, errors, advisory_conf = validate_and_flag_question(flagged_item)
    assert "MISSING_OPTIONS" in flags
    assert "MISSING_ANSWER_KEY" in flags
    assert "INVALID_LATEX" in flags
    assert "NEEDS_DIAGRAM_REVIEW" in flags
    assert len(errors) >= 4
    assert advisory_conf <= 0.75

    fp1 = compute_text_fingerprint("Find   Area", {"A": "10", "B": "20", "C": "30", "D": "40"})
    fp2 = compute_text_fingerprint("find area", {"a": "10", "b": "20", "c": "30", "d": "40"})
    assert fp1 == fp2

    img = Image.new("RGB", (1000, 1000), color="white")
    draw = ImageDraw.Draw(img)
    draw.rectangle([220, 120, 580, 380], outline="black", width=4)
    crop_bytes = crop_diagram_image(img, DiagramBoundingBox(ymin=100, xmin=200, ymax=400, xmax=600))
    assert crop_bytes.startswith(b"\x89PNG")


def test_katex_validation_covers_empty_environments_unsafe_commands_and_complex_valid_math() -> None:
    # Complex valid KaTeX expressions must NOT be falsely rejected
    valid_complex = (
        r"Compute $$\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}$$ and "
        r"$\left(\sum_{k=1}^{n} \binom{n}{k} x^k\right) + \sqrt[3]{27}$."
    )
    assert validate_latex_expressions(valid_complex) == []

    # Empty math spans
    empty_issues = [code for code, _sev, _msg in validate_latex_expressions(r"Value $   $ or $$ $$")]
    assert "EMPTY_MATH_EXPRESSION" in empty_issues

    # Mismatched \begin / \end and \left / \right
    env_issues = [
        code
        for code, _sev, _msg in validate_latex_expressions(
            r"$$\begin{matrix} a & b \end{pmatrix}$$"
        )
    ]
    assert "MISMATCHED_LATEX_ENVIRONMENT" in env_issues

    lr_issues = [
        code for code, _sev, _msg in validate_latex_expressions(r"Evaluate $\left( x + y )$")
    ]
    assert "UNBALANCED_LEFT_RIGHT" in lr_issues

    # Unsafe / unsupported command policy
    unsafe_issues = validate_latex_expressions(
        r"Click $\href{https://evil.example}{here}$ or $\write18{ls}$"
    )
    assert any(code == "UNSAFE_LATEX_CONSTRUCT" and sev == "error" for code, sev, _msg in unsafe_issues)

    # Escaped dollars and ordinary currency text vs mixed inline/display delimiters
    assert validate_latex_expressions(r"Rohan paid \$50 and received \$20 in change.") == []
    assert validate_latex_expressions(r"Find total for $\text{Price } \$50 + \$25$.") == []
    assert "UNBALANCED_MATH_DELIMITERS" in [
        c for c, _s, _m in validate_latex_expressions(r"A pencil costs $5 today.")
    ]
    assert validate_latex_expressions(r"Given $$a = b$$ compute $a + b$.") == []
    mixed_mismatch = [
        c for c, _s, _m in validate_latex_expressions(r"Given $$a = b$ and $c = d$$.")
    ]
    assert "UNBALANCED_MATH_DELIMITERS" in mixed_mismatch


def test_diagram_validation_catches_blank_crops_out_of_range_pages_and_text_contradictions() -> None:
    blank_img = Image.new("RGB", (200, 200), color="white")
    blank_buf = io.BytesIO()
    blank_img.save(blank_buf, format="PNG")
    crop_issues = validate_cropped_diagram_bytes(blank_buf.getvalue())
    assert any(code == "EMPTY_DIAGRAM_CROP" and sev == "error" for code, sev, _msg in crop_issues)

    corrupt_issues = validate_cropped_diagram_bytes(b"not-a-png")
    assert any(code == "INVALID_DIAGRAM_ASSET" and sev == "error" for code, sev, _msg in corrupt_issues)

    drawn_img = Image.new("RGB", (200, 200), color="white")
    ImageDraw.Draw(drawn_img).line([(20, 20), (180, 180)], fill="black", width=5)
    drawn_buf = io.BytesIO()
    drawn_img.save(drawn_buf, format="PNG")
    assert validate_cropped_diagram_bytes(drawn_buf.getvalue()) == []

    # Question mentions figure while has_diagram=False -> advisory warning without rewriting
    contradiction_item = ExtractedQuestionPayload(
        question_number=4,
        question_text="Find angle x in the figure below if AB is parallel to CD.",
        options={"A": "30", "B": "45", "C": "60", "D": "90"},
        suggested_correct_option="C",
        confidence_score=0.95,
        has_diagram=False,
        diagram_bbox=None,
    )
    flags, errors, _conf = validate_and_flag_question(
        contradiction_item,
        source_page=5,
        total_pages=4,
        page_image_path="",
    )
    assert "INVALID_PAGE_REFERENCE" in flags
    assert "INVALID_IMAGE_ASSET" in flags
    assert "DIAGRAM_REFERENCE_MISMATCH" in flags
    assert any(e["code"] == "DIAGRAM_REFERENCE_MISMATCH" and e["severity"] == "warning" for e in errors)
    assert any(e["code"] == "INVALID_PAGE_REFERENCE" and e["severity"] == "error" for e in errors)


def test_mixed_pdf_aggregation_across_all_page_combinations_and_conservative_unknown() -> None:
    # Conservative unknown heuristic must not force classification solely from uniform color
    img = Image.new("RGB", (1200, 1600), color="white")
    kind, evidence = infer_conservative_page_pdf_kind(img, "UNKNOWN")
    assert kind == "UNKNOWN"
    assert evidence["geminiPdfKind"] == "UNKNOWN"

    assert aggregate_document_pdf_kind(["DIGITAL", "DIGITAL"])[0] == "DIGITAL"
    assert aggregate_document_pdf_kind(["SCANNED", "SCANNED"])[0] == "SCANNED"
    assert aggregate_document_pdf_kind(["DIGITAL", "SCANNED"])[0] == "MIXED"
    assert aggregate_document_pdf_kind(["DIGITAL", "UNKNOWN"])[0] == "DIGITAL"
    assert aggregate_document_pdf_kind(["SCANNED", "UNKNOWN"])[0] == "SCANNED"
    assert aggregate_document_pdf_kind(["UNKNOWN", "MIXED"])[0] == "MIXED"
    assert aggregate_document_pdf_kind(["UNKNOWN", "UNKNOWN"])[0] == "UNKNOWN"

    kind_res, breakdown = aggregate_document_pdf_kind(["DIGITAL", "SCANNED", "UNKNOWN"])
    assert kind_res == "MIXED"
    assert breakdown["pageCounts"] == {"DIGITAL": 1, "SCANNED": 1, "MIXED": 0, "UNKNOWN": 1}


def test_scan_legibility_metrics_are_measurable_and_separate_from_ai_confidence() -> None:
    low_res_blank = Image.new("RGB", (400, 500), color="white")
    metrics = assess_page_scan_legibility(
        low_res_blank,
        extracted_question_count=1,
        total_extracted_chars=10,
        pdf_kind="SCANNED",
    )
    assert "LOW_SCAN_RESOLUTION" in metrics["flags"]
    assert "LOW_SCAN_CONTRAST" in metrics["flags"]
    assert "INSUFFICIENT_OCR_CONTENT" in metrics["flags"]
    assert metrics["metrics"]["width"] == 400
    assert metrics["metrics"]["height"] == 500

    crisp_high_res = Image.new("RGB", (1650, 2340), color="white")
    d = ImageDraw.Draw(crisp_high_res)
    for y in range(100, 2100, 80):
        d.line([(120, y), (1500, y)], fill="black", width=4)
    good_metrics = assess_page_scan_legibility(
        crisp_high_res,
        extracted_question_count=4,
        total_extracted_chars=360,
        pdf_kind="SCANNED",
    )
    assert good_metrics["flags"] == []


def test_advisory_taxonomy_matching_preserves_unknown_and_avoids_overwrites() -> None:
    taxonomy = [
        {"subjectSlug": "mathematics", "subjectName": "Mathematics", "sectionName": "Mathematics"},
        {"subjectSlug": "intelligence", "subjectName": "Intelligence", "sectionName": "Intelligence"},
    ]
    matched_item = ExtractedQuestionPayload(
        question_number=1,
        question_text="What is 12 x 12?",
        options={"A": "144", "B": "124", "C": "132", "D": "140"},
        suggested_correct_option="A",
        suggested_subject_slug="Mathematics",
        suggested_section_label="Mathematics",
        confidence_score=0.95,
    )
    res_ok = evaluate_advisory_taxonomy(matched_item, supported_taxonomy=taxonomy)
    assert res_ok["status"] == "MATCHED"
    assert res_ok["matchedSubjectSlug"] == "mathematics"
    assert res_ok["flags"] == []

    unknown_item = ExtractedQuestionPayload(
        question_number=2,
        question_text="What is photosynthesis?",
        options={"A": "Respiration", "B": "Food synthesis", "C": "Digestion", "D": "None"},
        suggested_correct_option="B",
        suggested_subject_slug="astronomy-unknown",
        suggested_section_label="Space Quiz",
        confidence_score=0.92,
    )
    res_unknown = evaluate_advisory_taxonomy(unknown_item, supported_taxonomy=taxonomy)
    assert res_unknown["status"] == "UNKNOWN"
    assert res_unknown["rawSubjectSlug"] == "astronomy-unknown"
    assert "UNKNOWN_TAXONOMY_TAG" in res_unknown["flags"]


def test_document_validation_handles_gaps_duplicates_section_restarts_and_page_boundaries() -> None:
    # 1. Cross-section restart (Mathematics Q1..Q2, Intelligence Q1..Q2) must NOT emit false duplicate errors
    section_drafts = [
        {
            "sourcePage": 1,
            "questionNumber": 1,
            "questionText": "Math Q1 text",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "languageCode": "en",
            "extractionFlags": [],
            "validationErrors": [],
            "rawExtraction": {"suggested_section_label": "Mathematics", "suggested_subject_slug": "mathematics"},
        },
        {
            "sourcePage": 1,
            "questionNumber": 2,
            "questionText": "Math Q2 text",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "languageCode": "en",
            "extractionFlags": [],
            "validationErrors": [],
            "rawExtraction": {"suggested_section_label": "Mathematics", "suggested_subject_slug": "mathematics"},
        },
        {
            "sourcePage": 2,
            "questionNumber": 1,
            "questionText": "Intelligence Q1 text",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "languageCode": "en",
            "extractionFlags": [],
            "validationErrors": [],
            "rawExtraction": {"suggested_section_label": "Intelligence", "suggested_subject_slug": "intelligence"},
        },
    ]
    sec_summary = validate_document_drafts(section_drafts, page_count=2)
    assert sec_summary["duplicateQuestionNumbers"] == []
    assert sec_summary["blockingErrorCount"] == 0

    # 2. Same-section duplicate -> blocking error; ambiguous duplicate -> warning; gap -> warning;
    #    boundary split -> advisory warning without auto-merging
    doc_drafts = [
        {
            "sourcePage": 1,
            "questionNumber": 1,
            "questionText": "Question one",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "languageCode": "en",
            "extractionFlags": [],
            "validationErrors": [],
            "rawExtraction": {"suggested_section_label": "Mathematics", "spans_page_boundary": False},
        },
        {
            "sourcePage": 1,
            "questionNumber": 1,
            "questionText": "Duplicate Q1 in Mathematics",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "languageCode": "en",
            "extractionFlags": [],
            "validationErrors": [],
            "rawExtraction": {"suggested_section_label": "Mathematics", "spans_page_boundary": False},
        },
        {
            "sourcePage": 2,
            "questionNumber": 3,
            "questionText": "Question three skipping Q2",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "languageCode": "en",
            "extractionFlags": [],
            "validationErrors": [],
            "rawExtraction": {"suggested_section_label": "Mathematics", "spans_page_boundary": True},
        },
        {
            "sourcePage": 2,
            "questionNumber": 5,
            "questionText": "Ambiguous Q5 no section first",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "languageCode": "en",
            "extractionFlags": [],
            "validationErrors": [],
            "rawExtraction": {"spans_page_boundary": False},
        },
        {
            "sourcePage": 3,
            "questionNumber": 5,
            "questionText": "Ambiguous Q5 no section page 3",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "languageCode": "en",
            "extractionFlags": [],
            "validationErrors": [],
            "rawExtraction": {"spans_page_boundary": False},
        },
    ]
    summary = validate_document_drafts(doc_drafts, page_count=3)
    # Never merges or deletes
    assert len(doc_drafts) == 5
    assert "DUPLICATE_QUESTION_NUMBER" in doc_drafts[0]["extractionFlags"]
    assert "DUPLICATE_QUESTION_NUMBER" in doc_drafts[1]["extractionFlags"]
    assert "QUESTION_NUMBER_GAP" in doc_drafts[2]["extractionFlags"]
    assert "PAGE_BOUNDARY_CONTINUATION" in doc_drafts[2]["extractionFlags"]
    assert "QUESTION_NUMBER_AMBIGUOUS_DUPLICATE" in doc_drafts[3]["extractionFlags"]
    assert "QUESTION_NUMBER_AMBIGUOUS_DUPLICATE" in doc_drafts[4]["extractionFlags"]
    assert summary["blockingErrorCount"] >= 1
    assert summary["warningCount"] >= 3
