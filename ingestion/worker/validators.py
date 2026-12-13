from __future__ import annotations

import hashlib
import io
import re
from typing import Dict, List, Tuple

from PIL import Image

from worker.schemas import DiagramBoundingBox, ExtractedQuestionPayload


class InvalidPdfArtifactError(ValueError):
    """Raised when uploaded/downloaded PDF bytes violate format or checksum constraints."""


def validate_pdf_bytes(
    raw_bytes: bytes,
    expected_sha256: str | None = None,
    max_bytes: int = 50 * 1024 * 1024,
) -> str:
    if not raw_bytes or len(raw_bytes) > max_bytes:
        raise InvalidPdfArtifactError(
            f"PDF byte length ({len(raw_bytes)}) is outside 1..{max_bytes}."
        )
    if not raw_bytes.startswith(b"%PDF-"):
        raise InvalidPdfArtifactError("File bytes missing valid %PDF- magic signature.")

    digest = hashlib.sha256(raw_bytes).hexdigest()
    if expected_sha256 and digest != expected_sha256.strip().lower():
        raise InvalidPdfArtifactError(
            f"SHA-256 checksum mismatch: expected {expected_sha256}, computed {digest}."
        )
    return digest


def validate_latex_delimiters(text: str) -> List[str]:
    flags: List[str] = []
    in_math = False
    brace_depth = 0
    i = 0
    n = len(text)

    while i < n:
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "$":
            if i + 1 < n and text[i + 1] == "$":
                i += 1
            in_math = not in_math
            i += 1
            continue
        if in_math:
            if ch == "{":
                brace_depth += 1
            elif ch == "}":
                brace_depth -= 1
                if brace_depth < 0:
                    flags.append("UNBALANCED_LATEX_BRACES")
                    break
        i += 1

    if in_math:
        flags.append("UNBALANCED_MATH_DELIMITERS")
    if brace_depth > 0 and "UNBALANCED_LATEX_BRACES" not in flags:
        flags.append("UNBALANCED_LATEX_BRACES")
    return flags


def compute_text_fingerprint(question_text: str, options: Dict[str, str]) -> str:
    norm_stem = re.sub(r"\s+", " ", question_text.strip().lower())
    normalized_map = {
        str(key).strip().upper(): re.sub(r"\s+", " ", str(val).strip().lower())
        for key, val in options.items()
    }
    norm_opts = "|".join(f"{k}:{normalized_map.get(k, '')}" for k in ("A", "B", "C", "D"))
    payload = f"{norm_stem}||{norm_opts}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def validate_and_flag_question(
    item: ExtractedQuestionPayload,
) -> Tuple[List[str], List[Dict[str, str]], float]:
    flags: List[str] = []
    errors: List[Dict[str, str]] = []

    if len(item.question_text.strip()) < 5:
        flags.append("INCOMPLETE_STEM")
        errors.append({"code": "INCOMPLETE_STEM", "message": "Question stem is suspiciously short."})

    required_keys = ("A", "B", "C", "D")
    missing_opts = [
        k for k in required_keys if not str(item.options.get(k, "")).strip()
    ]
    if missing_opts:
        flags.append("MISSING_OPTIONS")
        errors.append(
            {
                "code": "MISSING_OPTIONS",
                "message": f"Missing or empty options: {', '.join(missing_opts)}",
            }
        )

    if not item.suggested_correct_option:
        flags.append("MISSING_ANSWER_KEY")
        errors.append(
            {
                "code": "MISSING_ANSWER_KEY",
                "message": "No answer key extracted; mandatory human answer verification required.",
            }
        )

    latex_issues = validate_latex_delimiters(item.question_text)
    for opt_val in item.options.values():
        latex_issues.extend(validate_latex_delimiters(opt_val))
    if item.suggested_explanation:
        latex_issues.extend(validate_latex_delimiters(item.suggested_explanation))

    if latex_issues:
        flags.append("INVALID_LATEX")
        errors.append(
            {
                "code": "INVALID_LATEX",
                "message": f"Delimiter/brace issues: {', '.join(sorted(set(latex_issues)))}",
            }
        )

    if item.has_diagram and item.diagram_bbox is None:
        flags.append("NEEDS_DIAGRAM_REVIEW")
        errors.append(
            {
                "code": "NEEDS_DIAGRAM_REVIEW",
                "message": "Question indicates a diagram without valid bounding box.",
            }
        )

    advisory_confidence = float(item.confidence_score)
    if flags:
        advisory_confidence = min(advisory_confidence, 0.75)

    return flags, errors, round(max(0.0, min(1.0, advisory_confidence)), 4)


def crop_diagram_image(
    page_image: Image.Image,
    bbox: DiagramBoundingBox,
    padding_px: int = 8,
) -> bytes:
    width, height = page_image.size
    if width <= 0 or height <= 0:
        raise ValueError("Source page image has zero dimensions.")

    left = max(0, int((bbox.xmin / 1000.0) * width) - padding_px)
    top = max(0, int((bbox.ymin / 1000.0) * height) - padding_px)
    right = min(width, int((bbox.xmax / 1000.0) * width) + padding_px)
    bottom = min(height, int((bbox.ymax / 1000.0) * height) + padding_px)

    if right <= left or bottom <= top:
        raise ValueError("Computed crop box has non-positive dimensions.")

    cropped = page_image.crop((left, top, right, bottom))
    buf = io.BytesIO()
    cropped.save(buf, format="PNG")
    return buf.getvalue()
