from __future__ import annotations

import base64
from typing import Any, Protocol

from worker.schemas import PageExtractionResult

EXTRACTION_SYSTEM_INSTRUCTION = (
    "You are a careful examination digitization assistant for Indian school entrance tests "
    "(AISSEE and JNVST Class 6 & 9). Extract single-choice multiple-choice questions faithfully "
    "from the rendered page image. Format math using KaTeX-compatible LaTeX ($...$ inline, $$...$$ display). "
    "Output normalized [ymin, xmin, ymax, xmax] bounding boxes on a 0-1000 scale when a diagram is present. "
    "Report conservative confidence_score values and leave suggested_correct_option null unless explicitly printed on the page."
)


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
        raw_text = interaction.output_text or '{"pdf_kind":"UNKNOWN","questions":[]}'
        return PageExtractionResult.model_validate_json(raw_text)
