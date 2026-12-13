import hashlib
import pytest
from PIL import Image

from worker.config import WorkerSettings
from worker.schemas import DiagramBoundingBox, ExtractedQuestionPayload
from worker.validators import (
    InvalidPdfArtifactError,
    compute_text_fingerprint,
    crop_diagram_image,
    validate_and_flag_question,
    validate_latex_delimiters,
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
    crop_bytes = crop_diagram_image(img, DiagramBoundingBox(ymin=100, xmin=200, ymax=400, xmax=600))
    assert crop_bytes.startswith(b"\x89PNG")
