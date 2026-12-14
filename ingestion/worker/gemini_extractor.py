from __future__ import annotations

import base64
import re
from typing import Any, List, Protocol

from pydantic import ValidationError

from worker.schemas import PageExtractionResult

EXTRACTION_SYSTEM_INSTRUCTION = (
    "You are a careful examination digitization assistant for Indian school entrance tests "
    "(AISSEE and JNVST Class 6 & 9). Extract single-choice multiple-choice questions faithfully "
    "from the rendered page image without merging questions across page breaks. Format math using "
    "KaTeX-compatible LaTeX ($...$ inline, $$...$$ display). Output normalized [ymin, xmin, ymax, xmax] "
    "bounding boxes on a 0-1000 scale when a diagram is present. Include advisory suggested_subject_slug, "
    "suggested_section_label, and spans_page_boundary flags only when directly supported by the page. "
    "Report conservative confidence_score values and leave suggested_correct_option null unless explicitly printed on the page."
)

_SECRET_PATTERNS = (
    re.compile(r"postgres(?:ql)?://[^:\s]+:[^@\s]+@[^\s]+", re.IGNORECASE),
    re.compile(r"AIza[0-9A-Za-z_-]{10,}"),
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]+=*"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+\b"),
    re.compile(r"(?i)\b(?:[a-z0-9_]*(?:service_role_key|api[_-]?key|password|passwd|token|secret))\s*[:=]\s*\S+"),
)


def sanitize_error_diagnostic(message: str, max_length: int = 800) -> str:
    cleaned = message or ""
    for pattern in _SECRET_PATTERNS:
        cleaned = pattern.sub("[REDACTED]", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if len(cleaned) > max_length:
        return f"{cleaned[:max_length - 3]}..."
    return cleaned


class GeminiExtractionError(RuntimeError):
    error_code: str = "GEMINI_EXTRACTION_ERROR"
    retryable: bool = True

    def __init__(
        self,
        message: str,
        error_code: str | None = None,
        retryable: bool = True,
    ) -> None:
        super().__init__(sanitize_error_diagnostic(message))
        if error_code is not None:
            self.error_code = error_code
        self.retryable = retryable


class GeminiInteractionFailedError(GeminiExtractionError):
    error_code = "GEMINI_INTERACTION_INCOMPLETE"


class GeminiMissingOutputError(GeminiExtractionError):
    error_code = "GEMINI_MISSING_OUTPUT"


class GeminiInvalidStructuredOutputError(GeminiExtractionError):
    error_code = "GEMINI_INVALID_JSON"


class InteractionsClientProtocol(Protocol):
    @property
    def interactions(self) -> Any: ...


class GeminiPageExtractor:
    def __init__(
        self,
        api_key: str,
        model: str = "gemini-3.8-flash",
        client: InteractionsClientProtocol | None = None,
    ) -> None:
        self._model = model
        if client is not None:
            self._client = client
        else:
            from google import genai  # lazy import so offline tests stay decoupled if needed

            self._client = genai.Client(api_key=api_key)

    def extract_page(
        self,
        page_png_bytes: bytes,
        page_number: int,
        exam_name: str,
        target_class: int,
        language_code: str,
    ) -> PageExtractionResult:
        encoded_png = base64.b64encode(page_png_bytes).decode("ascii")
        prompt_text = (
            f"Extract all MCQs visible on page {page_number} of this {exam_name} "
            f"Class {target_class} historical exam booklet (language mode: {language_code})."
        )

        interaction = self._client.interactions.create(
            model=self._model,
            system_instruction=EXTRACTION_SYSTEM_INSTRUCTION,
            input=[
                {"type": "text", "text": prompt_text},
                {"type": "image", "data": encoded_png, "mime_type": "image/png"},
            ],
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": PageExtractionResult.model_json_schema(),
            },
            store=False,
        )

        if interaction is None:
            raise GeminiMissingOutputError(
                f"Gemini returned null interaction object for page {page_number}."
            )

        status = getattr(interaction, "status", None)
        if status is not None:
            normalized_status = str(status).strip().lower()
            if normalized_status != "completed":
                diag = _format_interaction_errors(getattr(interaction, "errors", None))
                suffix = f" Details: {diag}" if diag else ""
                raise GeminiInteractionFailedError(
                    f"Gemini interaction on page {page_number} finished with status={normalized_status}.{suffix}",
                    retryable=True,
                )

        raw_text = getattr(interaction, "output_text", None)
        if not isinstance(raw_text, str) or not raw_text.strip():
            raise GeminiMissingOutputError(
                f"Gemini interaction on page {page_number} returned missing or empty output_text."
            )

        try:
            return PageExtractionResult.model_validate_json(raw_text)
        except (ValidationError, ValueError) as exc:
            raise GeminiInvalidStructuredOutputError(
                f"Gemini output on page {page_number} failed structured JSON validation: {exc}"
            ) from exc


def _format_interaction_errors(errors: Any) -> str:
    if not errors:
        return ""
    parts: List[str] = []
    if isinstance(errors, (list, tuple)):
        for err in errors[:3]:
            if isinstance(err, dict):
                code = err.get("code")
                msg = err.get("message") or ""
            else:
                code = getattr(err, "code", None)
                msg = getattr(err, "message", "") or ""
            label = f"[{code}] {msg}".strip() if code is not None else str(msg).strip()
            if label:
                parts.append(sanitize_error_diagnostic(label, max_length=250))
    return "; ".join(parts)
