from __future__ import annotations

import hashlib
import io
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

from PIL import Image, ImageFilter, ImageOps, ImageStat, UnidentifiedImageError

from worker.schemas import DiagramBoundingBox, ExtractedQuestionPayload

# Measurable scan-legibility thresholds (strictly decoupled from Gemini confidence)
MIN_SCAN_RESOLUTION_PX = 900
MIN_SCAN_CONTRAST_STDDEV = 12.0
MIN_SCAN_EDGE_SHARPNESS_STDDEV = 8.0
MIN_SCAN_DYNAMIC_RANGE = 40.0
MIN_CHARS_PER_EXTRACTED_QUESTION = 25.0

# Measurable cropped diagram image thresholds
MIN_DIAGRAM_CROP_DIMENSION_PX = 8
MIN_DIAGRAM_CROP_STDDEV = 1.5
MIN_BBOX_SPAN_0_1000 = 5

# Unsafe HTML/DOM/TeX primitive commands rejected cleanly regardless of KaTeX trust setting
_UNSAFE_LATEX_COMMANDS = frozenset(
    {
        "href",
        "url",
        "htmlid",
        "htmlclass",
        "htmlstyle",
        "htmldata",
        "includegraphics",
        "write",
        "write18",
        "input",
        "include",
        "catcode",
        "def",
        "gdef",
        "edef",
        "xdef",
        "newcommand",
        "renewcommand",
        "openin",
        "openout",
    }
)

_DIAGRAM_TEXT_REF_REGEX = re.compile(
    r"\b(?:in\s+the\s+(?:given\s+|above\s+|below\s+|adjoining\s+|following\s+)?(?:figure|diagram)|"
    r"refer\s+to\s+the\s+(?:figure|diagram)|"
    r"shown\s+(?:in\s+the\s+(?:figure|diagram)|below\s+in\s+figure)|"
    r"shaded\s+(?:region|portion|area))\b",
    re.IGNORECASE,
)

# Canonical repository subject/section slug normalization aliases already backed by seed.sql / 010.
_CANONICAL_REPOSITORY_TAXONOMY_ALIASES: Dict[str, str] = {
    "math": "mathematics",
    "maths": "mathematics",
    "mathematics": "mathematics",
    "intelligence": "intelligence",
    "reasoning": "intelligence",
    "language": "language",
    "english": "english",
    "hindi": "hindi",
    "gk": "general-knowledge",
    "general knowledge": "general-knowledge",
    "general-knowledge": "general-knowledge",
    "general science": "general-science",
    "general-science": "general-science",
    "science": "general-science",
    "social studies": "social-studies",
    "social-studies": "social-studies",
    "mental ability": "mental-ability",
    "mental-ability": "mental-ability",
    "arithmetic": "arithmetic",
}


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


def _validate_math_segment(segment: str) -> List[Tuple[str, str, str]]:
    issues: List[Tuple[str, str, str]] = []
    if not segment.strip():
        issues.append(
            (
                "EMPTY_MATH_EXPRESSION",
                "error",
                "Empty KaTeX math expression between delimiters.",
            )
        )
        return issues

    # Trailing single unescaped backslash is invalid inside math mode
    trailing_slashes = 0
    for ch in reversed(segment.rstrip()):
        if ch == "\\":
            trailing_slashes += 1
        else:
            break
    if trailing_slashes % 2 == 1:
        issues.append(
            (
                "MALFORMED_LATEX_COMMAND",
                "error",
                "Dangling backslash command at end of math expression.",
            )
        )

    env_stack: List[str] = []
    left_right_depth = 0
    i = 0
    n = len(segment)
    while i < n:
        if segment[i] != "\\":
            i += 1
            continue
        i += 1
        if i >= n:
            break
        if segment[i].isalpha():
            start = i
            while i < n and (segment[i].isalpha() or segment[i].isdigit()):
                i += 1
            cmd = segment[start:i]
            cmd_lower = cmd.lower()
            if cmd_lower in _UNSAFE_LATEX_COMMANDS:
                issues.append(
                    (
                        "UNSAFE_LATEX_CONSTRUCT",
                        "error",
                        f"Unsupported or unsafe LaTeX command '\\{cmd}'.",
                    )
                )
            elif cmd == "left":
                left_right_depth += 1
            elif cmd == "right":
                left_right_depth -= 1
                if left_right_depth < 0:
                    issues.append(
                        (
                            "UNBALANCED_LEFT_RIGHT",
                            "error",
                            "Unmatched '\\right' without preceding '\\left'.",
                        )
                    )
                    left_right_depth = 0
            elif cmd == "begin" or cmd == "end":
                j = i
                while j < n and segment[j].isspace():
                    j += 1
                if j < n and segment[j] == "{":
                    end_brace = segment.find("}", j + 1)
                    if end_brace != -1:
                        env_name = segment[j + 1 : end_brace].strip()
                        i = end_brace + 1
                        if cmd == "begin":
                            env_stack.append(env_name)
                        else:
                            if not env_stack or env_stack[-1] != env_name:
                                issues.append(
                                    (
                                        "MISMATCHED_LATEX_ENVIRONMENT",
                                        "error",
                                        f"Mismatched '\\end{{{env_name}}}' environment.",
                                    )
                                )
                            else:
                                env_stack.pop()
        else:
            i += 1

    if env_stack:
        issues.append(
            (
                "MISMATCHED_LATEX_ENVIRONMENT",
                "error",
                f"Unclosed '\\begin{{{env_stack[-1]}}}' environment.",
            )
        )
    if left_right_depth > 0:
        issues.append(
            (
                "UNBALANCED_LEFT_RIGHT",
                "error",
                "Unclosed '\\left' delimiter without matching '\\right'.",
            )
        )
    return issues


def validate_latex_expressions(text: str) -> List[Tuple[str, str, str]]:
    """
    Validate inline ($...$) and display ($$...$$) LaTeX expressions without
    rewriting content or rejecting valid KaTeX mathematical macros.
    Shared contract kept aligned with src/domain/admin/ingestion.ts:
    escaped dollars (\\$), empty spans, dangling trailing backslashes,
    balanced {} braces, \\begin/\\end environments, \\left/\\right pairs,
    and disallowed unsafe commands (_UNSAFE_LATEX_COMMANDS).
    """
    if not text:
        return []

    issues: List[Tuple[str, str, str]] = []
    in_math = False
    math_delim = "$"
    math_start_idx = 0
    brace_depth = 0
    i = 0
    n = len(text)

    while i < n:
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "$":
            delim = "$$" if (i + 1 < n and text[i + 1] == "$") else "$"
            if not in_math:
                in_math = True
                math_delim = delim
                math_start_idx = i + len(delim)
            else:
                if delim != math_delim:
                    issues.append(
                        (
                            "UNBALANCED_MATH_DELIMITERS",
                            "error",
                            f"Mismatched math delimiter: opened with {math_delim}, closed with {delim}.",
                        )
                    )
                segment = text[math_start_idx:i]
                issues.extend(_validate_math_segment(segment))
                in_math = False
            i += len(delim)
            continue
        if in_math:
            if ch == "{":
                brace_depth += 1
            elif ch == "}":
                brace_depth -= 1
                if brace_depth < 0:
                    issues.append(
                        (
                            "UNBALANCED_LATEX_BRACES",
                            "error",
                            "Closing '}' brace without matching '{' inside math mode.",
                        )
                    )
                    brace_depth = 0
        i += 1

    if in_math:
        issues.append(
            (
                "UNBALANCED_MATH_DELIMITERS",
                "error",
                f"Unclosed math delimiter '{math_delim}'.",
            )
        )
    if brace_depth > 0:
        issues.append(
            (
                "UNBALANCED_LATEX_BRACES",
                "error",
                "Unclosed '{' brace inside math mode.",
            )
        )

    deduped: List[Tuple[str, str, str]] = []
    seen = set()
    for entry in issues:
        if entry[0] not in seen:
            seen.add(entry[0])
            deduped.append(entry)
    return deduped


def validate_latex_delimiters(text: str) -> List[str]:
    return [code for code, _severity, _msg in validate_latex_expressions(text)]


def compute_text_fingerprint(question_text: str, options: Dict[str, str]) -> str:
    norm_stem = re.sub(r"\s+", " ", question_text.strip().lower())
    normalized_map = {
        str(key).strip().upper(): re.sub(r"\s+", " ", str(val).strip().lower())
        for key, val in options.items()
    }
    norm_opts = "|".join(f"{k}:{normalized_map.get(k, '')}" for k in ("A", "B", "C", "D"))
    payload = f"{norm_stem}||{norm_opts}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def validate_cropped_diagram_bytes(crop_bytes: bytes | None) -> List[Tuple[str, str, str]]:
    if not crop_bytes:
        return [("INVALID_DIAGRAM_ASSET", "error", "Cropped diagram bytes are empty.")]

    try:
        with Image.open(io.BytesIO(crop_bytes)) as img:
            img.load()
            width, height = img.size
            if width < MIN_DIAGRAM_CROP_DIMENSION_PX or height < MIN_DIAGRAM_CROP_DIMENSION_PX:
                return [
                    (
                        "EMPTY_DIAGRAM_CROP",
                        "error",
                        f"Cropped diagram dimensions ({width}x{height}) are below {MIN_DIAGRAM_CROP_DIMENSION_PX}px.",
                    )
                ]
            gray = ImageOps.grayscale(img)
            stddev = float(ImageStat.Stat(gray).stddev[0])
            if stddev < MIN_DIAGRAM_CROP_STDDEV:
                return [
                    (
                        "EMPTY_DIAGRAM_CROP",
                        "error",
                        f"Cropped diagram image appears uniform/blank (stddev={stddev:.2f}).",
                    )
                ]
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        return [
            (
                "INVALID_DIAGRAM_ASSET",
                "error",
                f"Cropped diagram image failed PNG decode validation: {exc}",
            )
        ]

    return []


def _append_issue(
    flags: List[str],
    errors: List[Dict[str, Any]],
    *,
    flag: str,
    code: str,
    severity: str,
    message: str,
    field: Optional[str] = None,
) -> None:
    if flag not in flags:
        flags.append(flag)
    entry: Dict[str, Any] = {
        "code": code,
        "severity": severity,
        "message": message,
    }
    if field:
        entry["field"] = field
    errors.append(entry)


def validate_and_flag_question(
    item: ExtractedQuestionPayload,
    *,
    source_page: Optional[int] = None,
    total_pages: Optional[int] = None,
    page_image_path: Optional[str] = None,
    cropped_diagram_bytes: Optional[bytes] = None,
) -> Tuple[List[str], List[Dict[str, Any]], float]:
    flags: List[str] = []
    errors: List[Dict[str, Any]] = []

    if len(item.question_text.strip()) < 5:
        _append_issue(
            flags,
            errors,
            flag="INCOMPLETE_STEM",
            code="INCOMPLETE_STEM",
            severity="error",
            field="question_text",
            message="Question stem is suspiciously short.",
        )

    required_keys = ("A", "B", "C", "D")
    missing_opts = [
        k for k in required_keys if not str(item.options.get(k, "")).strip()
    ]
    if missing_opts:
        _append_issue(
            flags,
            errors,
            flag="MISSING_OPTIONS",
            code="MISSING_OPTIONS",
            severity="error",
            field="options",
            message=f"Missing or empty options: {', '.join(missing_opts)}",
        )

    if not item.suggested_correct_option:
        _append_issue(
            flags,
            errors,
            flag="MISSING_ANSWER_KEY",
            code="MISSING_ANSWER_KEY",
            severity="warning",
            field="suggested_correct_option",
            message="No answer key extracted; mandatory human answer verification required.",
        )

    math_sources: List[Tuple[str, str]] = [("question_text", item.question_text)]
    for opt_k, opt_val in item.options.items():
        math_sources.append((f"options.{opt_k}", str(opt_val)))
    if item.suggested_explanation:
        math_sources.append(("suggested_explanation", item.suggested_explanation))

    for field_name, expr in math_sources:
        for code, severity, msg in validate_latex_expressions(expr):
            if code == "UNSAFE_LATEX_CONSTRUCT":
                _append_issue(
                    flags,
                    errors,
                    flag="UNSAFE_LATEX_CONSTRUCT",
                    code=code,
                    severity=severity,
                    field=field_name,
                    message=msg,
                )
            _append_issue(
                flags,
                errors,
                flag="INVALID_LATEX",
                code=code,
                severity=severity,
                field=field_name,
                message=msg,
            )

    if source_page is not None and total_pages is not None:
        if source_page < 1 or source_page > total_pages:
            _append_issue(
                flags,
                errors,
                flag="INVALID_PAGE_REFERENCE",
                code="INVALID_PAGE_REFERENCE",
                severity="error",
                field="source_page",
                message=f"Source page {source_page} is outside valid document page range 1..{total_pages}.",
            )

    if page_image_path is not None and not page_image_path.strip():
        _append_issue(
            flags,
            errors,
            flag="INVALID_IMAGE_ASSET",
            code="INVALID_IMAGE_ASSET",
            severity="error",
            field="page_image_path",
            message="Missing persisted page image asset reference.",
        )

    if item.has_diagram and item.diagram_bbox is None:
        _append_issue(
            flags,
            errors,
            flag="NEEDS_DIAGRAM_REVIEW",
            code="NEEDS_DIAGRAM_REVIEW",
            severity="error",
            field="diagram_bbox",
            message="Question indicates a diagram without a valid bounding box.",
        )
    elif item.has_diagram and item.diagram_bbox is not None:
        span_y = item.diagram_bbox.ymax - item.diagram_bbox.ymin
        span_x = item.diagram_bbox.xmax - item.diagram_bbox.xmin
        if span_y < MIN_BBOX_SPAN_0_1000 or span_x < MIN_BBOX_SPAN_0_1000:
            _append_issue(
                flags,
                errors,
                flag="DEGENERATE_DIAGRAM_BBOX",
                code="DEGENERATE_DIAGRAM_BBOX",
                severity="warning",
                field="diagram_bbox",
                message="Diagram bounding box is suspiciously narrow.",
            )
            if "NEEDS_DIAGRAM_REVIEW" not in flags:
                flags.append("NEEDS_DIAGRAM_REVIEW")

        if cropped_diagram_bytes is not None:
            for crop_code, crop_sev, crop_msg in validate_cropped_diagram_bytes(cropped_diagram_bytes):
                _append_issue(
                    flags,
                    errors,
                    flag=crop_code,
                    code=crop_code,
                    severity=crop_sev,
                    field="cropped_diagram_path",
                    message=crop_msg,
                )
                if "NEEDS_DIAGRAM_REVIEW" not in flags:
                    flags.append("NEEDS_DIAGRAM_REVIEW")

    if not item.has_diagram and _DIAGRAM_TEXT_REF_REGEX.search(item.question_text):
        _append_issue(
            flags,
            errors,
            flag="DIAGRAM_REFERENCE_MISMATCH",
            code="DIAGRAM_REFERENCE_MISMATCH",
            severity="warning",
            field="has_diagram",
            message="Question text references a figure/diagram while has_diagram is false.",
        )

    advisory_confidence = float(item.confidence_score)
    if flags:
        advisory_confidence = min(advisory_confidence, 0.75)

    return flags, errors, round(max(0.0, min(1.0, advisory_confidence)), 4)


def infer_conservative_page_pdf_kind(
    page_image: Image.Image,
    gemini_pdf_kind: str,
) -> Tuple[str, Dict[str, Any]]:
    """
    Preserve Gemini's page-level classification alongside measurable image signals.
    Never forces DIGITAL/SCANNED solely from uniform color or subtle texture when
    gemini_pdf_kind is UNKNOWN.
    """
    normalized_gemini = str(gemini_pdf_kind or "UNKNOWN").strip().upper()
    if normalized_gemini not in ("DIGITAL", "SCANNED", "MIXED", "UNKNOWN"):
        normalized_gemini = "UNKNOWN"

    gray = ImageOps.grayscale(page_image)
    stat = ImageStat.Stat(gray)
    contrast_stddev = round(float(stat.stddev[0]), 3)
    min_val, max_val = stat.extrema[0]
    evidence = {
        "geminiPdfKind": normalized_gemini,
        "width": int(page_image.size[0]),
        "height": int(page_image.size[1]),
        "contrastStddev": contrast_stddev,
        "minLuma": int(min_val),
        "maxLuma": int(max_val),
    }

    # Conservative policy: keep UNKNOWN unless page extraction explicitly signals DIGITAL/SCANNED/MIXED
    return normalized_gemini, evidence


def aggregate_document_pdf_kind(page_kinds: Sequence[str]) -> Tuple[str, Dict[str, Any]]:
    counts = {"DIGITAL": 0, "SCANNED": 0, "MIXED": 0, "UNKNOWN": 0}
    normalized_list: List[str] = []
    for raw in page_kinds:
        kind = str(raw or "UNKNOWN").strip().upper()
        if kind not in counts:
            kind = "UNKNOWN"
        counts[kind] += 1
        normalized_list.append(kind)

    if counts["MIXED"] > 0 or (counts["DIGITAL"] > 0 and counts["SCANNED"] > 0):
        doc_kind = "MIXED"
    elif counts["DIGITAL"] > 0:
        doc_kind = "DIGITAL"
    elif counts["SCANNED"] > 0:
        doc_kind = "SCANNED"
    else:
        doc_kind = "UNKNOWN"

    return doc_kind, {
        "pageCounts": counts,
        "classifiedPageKinds": normalized_list,
    }


def assess_page_scan_legibility(
    page_image: Image.Image,
    *,
    extracted_question_count: int,
    total_extracted_chars: int,
    pdf_kind: str,
) -> Dict[str, Any]:
    """Compute measurable image-quality metrics strictly decoupled from AI confidence."""
    width, height = page_image.size
    min_dim = min(width, height)
    gray = ImageOps.grayscale(page_image)
    stat = ImageStat.Stat(gray)
    contrast_stddev = float(stat.stddev[0])
    min_luma, max_luma = stat.extrema[0]
    dynamic_range = float(max_luma - min_luma)
    edge_img = gray.filter(ImageFilter.FIND_EDGES)
    edge_sharpness = float(ImageStat.Stat(edge_img).stddev[0])

    flags: List[str] = []
    issues: List[Dict[str, Any]] = []

    if min_dim < MIN_SCAN_RESOLUTION_PX:
        _append_issue(
            flags,
            issues,
            flag="LOW_SCAN_RESOLUTION",
            code="LOW_SCAN_RESOLUTION",
            severity="warning",
            message=(
                f"Page image minimum dimension ({min_dim}px) is below {MIN_SCAN_RESOLUTION_PX}px threshold."
            ),
        )

    if contrast_stddev < MIN_SCAN_CONTRAST_STDDEV or dynamic_range < MIN_SCAN_DYNAMIC_RANGE:
        _append_issue(
            flags,
            issues,
            flag="LOW_SCAN_CONTRAST",
            code="LOW_SCAN_CONTRAST",
            severity="warning",
            message=(
                f"Low page contrast (stddev={contrast_stddev:.2f}, range={dynamic_range:.0f}); review source clarity."
            ),
        )
    elif edge_sharpness < MIN_SCAN_EDGE_SHARPNESS_STDDEV:
        _append_issue(
            flags,
            issues,
            flag="BLURRY_SCAN_PAGE",
            code="BLURRY_SCAN_PAGE",
            severity="warning",
            message=(
                f"Low edge sharpness ({edge_sharpness:.2f} < {MIN_SCAN_EDGE_SHARPNESS_STDDEV:.1f}); scan may be blurry."
            ),
        )

    if extracted_question_count == 0:
        _append_issue(
            flags,
            issues,
            flag="EMPTY_EXTRACTION_PAGE",
            code="EMPTY_EXTRACTION_PAGE",
            severity="warning",
            message="No questions were extracted on this page; verify whether page is cover/instructions or missed scan.",
        )
    elif (
        str(pdf_kind).upper() in ("SCANNED", "MIXED")
        and (total_extracted_chars / max(1, extracted_question_count)) < MIN_CHARS_PER_EXTRACTED_QUESTION
    ):
        _append_issue(
            flags,
            issues,
            flag="INSUFFICIENT_OCR_CONTENT",
            code="INSUFFICIENT_OCR_CONTENT",
            severity="warning",
            message="Extracted scanned text density per question is unusually low.",
        )

    return {
        "flags": flags,
        "issues": issues,
        "metrics": {
            "width": int(width),
            "height": int(height),
            "minDimensionPx": int(min_dim),
            "contrastStddev": round(contrast_stddev, 3),
            "dynamicRange": round(dynamic_range, 1),
            "edgeSharpnessStddev": round(edge_sharpness, 3),
            "extractedQuestionCount": int(extracted_question_count),
            "totalExtractedChars": int(total_extracted_chars),
        },
    }


def _slugify(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", value.strip().lower()).strip("-")


def evaluate_advisory_taxonomy(
    item: ExtractedQuestionPayload,
    supported_taxonomy: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Validate extracted subject/section suggestions strictly as advisory signals
    against supplied document taxonomy (or canonical repository aliases when absent).
    Never invents or mutates verified subject_id/section_id.
    """
    raw_subject = item.suggested_subject_slug.strip() if item.suggested_subject_slug else None
    raw_section = item.suggested_section_label.strip() if item.suggested_section_label else None

    if not raw_subject and not raw_section:
        return {
            "status": "UNSPECIFIED",
            "isAdvisory": True,
            "rawSubjectSlug": None,
            "rawSectionLabel": None,
            "matchedSubjectSlug": None,
            "flags": [],
            "issues": [],
        }

    allowed_by_norm: Dict[str, List[str]] = {}
    if supported_taxonomy:
        for entry in supported_taxonomy:
            subj_slug = str(entry.get("subjectSlug") or "").strip().lower()
            subj_name = str(entry.get("subjectName") or "").strip()
            sec_slug = str(entry.get("sectionSlug") or "").strip().lower()
            sec_name = str(entry.get("sectionName") or "").strip()
            canonical = subj_slug or _slugify(subj_name or sec_name)
            if not canonical:
                continue
            for key_candidate in (subj_slug, _slugify(subj_name), sec_slug, _slugify(sec_name)):
                if key_candidate:
                    allowed_by_norm.setdefault(key_candidate, [])
                    if canonical not in allowed_by_norm[key_candidate]:
                        allowed_by_norm[key_candidate].append(canonical)
    else:
        for alias, target in _CANONICAL_REPOSITORY_TAXONOMY_ALIASES.items():
            allowed_by_norm.setdefault(_slugify(alias), [])
            if target not in allowed_by_norm[_slugify(alias)]:
                allowed_by_norm[_slugify(alias)].append(target)

    matched_candidates: List[str] = []
    unmatched_tags: List[str] = []
    for raw_tag in (raw_subject, raw_section):
        if not raw_tag:
            continue
        norm = _slugify(raw_tag)
        hits = allowed_by_norm.get(norm)
        if not hits and norm in _CANONICAL_REPOSITORY_TAXONOMY_ALIASES:
            alias_target = _CANONICAL_REPOSITORY_TAXONOMY_ALIASES[norm]
            hits = allowed_by_norm.get(alias_target)
        if hits:
            for h in hits:
                if h not in matched_candidates:
                    matched_candidates.append(h)
        else:
            unmatched_tags.append(raw_tag)

    flags: List[str] = []
    issues: List[Dict[str, Any]] = []
    if len(matched_candidates) == 1 and not unmatched_tags:
        status = "MATCHED"
        matched_slug: Optional[str] = matched_candidates[0]
    elif len(matched_candidates) > 1:
        status = "AMBIGUOUS"
        matched_slug = None
        _append_issue(
            flags,
            issues,
            flag="AMBIGUOUS_TAXONOMY_TAG",
            code="AMBIGUOUS_TAXONOMY_TAG",
            severity="warning",
            field="suggested_subject_slug",
            message=(
                f"Advisory tags '{raw_subject or ''}' / '{raw_section or ''}' match multiple subjects; human confirmation required."
            ),
        )
    else:
        status = "AMBIGUOUS" if matched_candidates else "UNKNOWN"
        matched_slug = matched_candidates[0] if matched_candidates else None
        _append_issue(
            flags,
            issues,
            flag="UNKNOWN_TAXONOMY_TAG",
            code="UNKNOWN_TAXONOMY_TAG",
            severity="warning",
            field="suggested_subject_slug",
            message=(
                f"Unrecognized advisory taxonomy label '{', '.join(unmatched_tags)}'; preserved verbatim for human review."
            ),
        )

    return {
        "status": status,
        "isAdvisory": True,
        "rawSubjectSlug": raw_subject,
        "rawSectionLabel": raw_section,
        "matchedSubjectSlug": matched_slug,
        "flags": flags,
        "issues": issues,
    }


def _extract_section_context(draft: Dict[str, Any]) -> Optional[str]:
    raw = draft.get("rawExtraction") or {}
    label = (
        raw.get("suggested_section_label")
        or raw.get("suggested_subject_slug")
        or (raw.get("advisoryTaxonomy") or {}).get("matchedSubjectSlug")
    )
    if isinstance(label, str) and label.strip():
        return _slugify(label)
    return None


def validate_document_drafts(
    drafts: List[Dict[str, Any]],
    *,
    page_count: int,
    page_summaries: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Perform deterministic document-level validation across all extracted drafts
    without deleting, merging, or silently renumbering questions.
    """
    duplicate_numbers: List[int] = []
    ambiguous_duplicates: List[int] = []
    gaps: List[Dict[str, Any]] = []
    boundary_continuations: List[int] = []

    # Group occurrences by (section_context, language_code, question_number)
    grouped_occurrences: Dict[Tuple[Optional[str], str, int], List[int]] = {}
    for idx, draft in enumerate(drafts):
        q_num = int(draft["questionNumber"])
        lang = str(draft.get("languageCode") or "en")
        section_ctx = _extract_section_context(draft)
        grouped_occurrences.setdefault((section_ctx, lang, q_num), []).append(idx)

        raw = draft.get("rawExtraction") or {}
        if raw.get("spans_page_boundary") or raw.get("continues_from_question_number") is not None:
            boundary_continuations.append(q_num)
            flags = draft.setdefault("extractionFlags", [])
            errors = draft.setdefault("validationErrors", [])
            _append_issue(
                flags,
                errors,
                flag="PAGE_BOUNDARY_CONTINUATION",
                code="PAGE_BOUNDARY_CONTINUATION",
                severity="warning",
                field="question_number",
                message=f"Question {q_num} spans a page boundary; preserved separately for human review.",
            )

    for (section_ctx, _lang, q_num), indices in grouped_occurrences.items():
        if len(indices) <= 1:
            continue
        if section_ctx is not None:
            if q_num not in duplicate_numbers:
                duplicate_numbers.append(q_num)
            for idx in indices:
                flags = drafts[idx].setdefault("extractionFlags", [])
                errors = drafts[idx].setdefault("validationErrors", [])
                _append_issue(
                    flags,
                    errors,
                    flag="DUPLICATE_QUESTION_NUMBER",
                    code="DUPLICATE_QUESTION_NUMBER",
                    severity="error",
                    field="question_number",
                    message=(
                        f"Duplicate question number {q_num} within section '{section_ctx}'."
                    ),
                )
        else:
            if q_num not in ambiguous_duplicates:
                ambiguous_duplicates.append(q_num)
            for idx in indices:
                flags = drafts[idx].setdefault("extractionFlags", [])
                errors = drafts[idx].setdefault("validationErrors", [])
                _append_issue(
                    flags,
                    errors,
                    flag="QUESTION_NUMBER_AMBIGUOUS_DUPLICATE",
                    code="QUESTION_NUMBER_AMBIGUOUS_DUPLICATE",
                    severity="warning",
                    field="question_number",
                    message=(
                        f"Question number {q_num} repeats across pages with unspecified section context; verify section restart vs duplicate."
                    ),
                )

    # Gap & ordering anomalies evaluated per (section_ctx, language_code) sequence
    section_sequences: Dict[Tuple[Optional[str], str], List[Tuple[int, int]]] = {}
    for idx, draft in enumerate(drafts):
        q_num = int(draft["questionNumber"])
        lang = str(draft.get("languageCode") or "en")
        section_ctx = _extract_section_context(draft)
        section_sequences.setdefault((section_ctx, lang), []).append((idx, q_num))

    for (section_ctx, _lang), seq in section_sequences.items():
        if len(seq) < 2:
            continue
        seen_in_seq: List[int] = []
        prev_num: Optional[int] = None
        for idx, q_num in seq:
            if prev_num is not None:
                if q_num < prev_num and q_num not in seen_in_seq:
                    flags = drafts[idx].setdefault("extractionFlags", [])
                    errors = drafts[idx].setdefault("validationErrors", [])
                    _append_issue(
                        flags,
                        errors,
                        flag="QUESTION_NUMBER_ORDER_WARNING",
                        code="QUESTION_NUMBER_ORDER_WARNING",
                        severity="warning",
                        field="question_number",
                        message=f"Question {q_num} appeared after question {prev_num}.",
                    )
                elif q_num > prev_num + 1:
                    missing = list(range(prev_num + 1, q_num))
                    gaps.append({"section": section_ctx, "missing": missing})
                    flags = drafts[idx].setdefault("extractionFlags", [])
                    errors = drafts[idx].setdefault("validationErrors", [])
                    _append_issue(
                        flags,
                        errors,
                        flag="QUESTION_NUMBER_GAP",
                        code="QUESTION_NUMBER_GAP",
                        severity="warning",
                        field="question_number",
                        message=(
                            f"Gap before question {q_num}: missing {', '.join(str(m) for m in missing)}."
                        ),
                    )
            if q_num > (prev_num or 0):
                prev_num = q_num
            seen_in_seq.append(q_num)

    # Deduplicate flags list deterministically on each draft
    blocking_error_count = 0
    warning_count = 0
    for draft in drafts:
        draft["extractionFlags"] = sorted(set(draft.get("extractionFlags", [])))
        for err in draft.get("validationErrors", []):
            if isinstance(err, dict):
                if err.get("severity") == "error":
                    blocking_error_count += 1
                else:
                    warning_count += 1

    pages_with_zero_questions = [
        int(ps["pageNumber"])
        for ps in (page_summaries or [])
        if int(ps.get("questionCount", 0)) == 0
    ]
    low_legibility_pages = [
        int(ps["pageNumber"])
        for ps in (page_summaries or [])
        if any(
            f in ("LOW_SCAN_RESOLUTION", "LOW_SCAN_CONTRAST", "BLURRY_SCAN_PAGE", "INSUFFICIENT_OCR_CONTENT")
            for f in ps.get("scanFlags", [])
        )
    ]

    return {
        "pageCount": page_count,
        "totalDrafts": len(drafts),
        "flaggedDrafts": sum(1 for d in drafts if d.get("extractionFlags")),
        "blockingErrorCount": blocking_error_count,
        "warningCount": warning_count,
        "questionNumberGaps": gaps,
        "duplicateQuestionNumbers": sorted(duplicate_numbers),
        "ambiguousDuplicates": sorted(ambiguous_duplicates),
        "pageBoundaryContinuations": sorted(set(boundary_continuations)),
        "pagesWithZeroQuestions": pages_with_zero_questions,
        "lowLegibilityPages": low_legibility_pages,
    }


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
