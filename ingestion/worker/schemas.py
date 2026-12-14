from __future__ import annotations

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field, model_validator


class DiagramBoundingBox(BaseModel):
    ymin: int = Field(..., ge=0, le=1000)
    xmin: int = Field(..., ge=0, le=1000)
    ymax: int = Field(..., ge=0, le=1000)
    xmax: int = Field(..., ge=0, le=1000)

    @model_validator(mode="after")
    def validate_extent(self) -> "DiagramBoundingBox":
        if self.ymax <= self.ymin or self.xmax <= self.xmin:
            raise ValueError("Bounding box ymax must exceed ymin and xmax must exceed xmin.")
        return self


class ExtractedQuestionPayload(BaseModel):
    question_number: int = Field(..., ge=1, le=500)
    question_text: str = Field(..., min_length=1)
    options: Dict[str, str] = Field(default_factory=dict)
    suggested_correct_option: Optional[Literal["A", "B", "C", "D"]] = None
    suggested_marks: float = Field(default=1.0, ge=0.0)
    suggested_negative_marks: float = Field(default=0.0, ge=0.0)
    suggested_explanation: Optional[str] = None
    passage_text: Optional[str] = None
    language_code: Literal["en", "hi", "bilingual_en_hi"] = "en"
    suggested_subject_slug: Optional[str] = None
    suggested_section_label: Optional[str] = None
    suggested_topic_label: Optional[str] = None
    suggested_difficulty: Optional[Literal["easy", "medium", "difficult"]] = None
    spans_page_boundary: bool = False
    continues_from_question_number: Optional[int] = Field(default=None, ge=1, le=500)
    confidence_score: float = Field(..., ge=0.0, le=1.0)
    has_diagram: bool = False
    diagram_bbox: Optional[DiagramBoundingBox] = None


class PageExtractionResult(BaseModel):
    pdf_kind: Literal["DIGITAL", "SCANNED", "MIXED", "UNKNOWN"] = "UNKNOWN"
    has_incomplete_trailing_fragment: bool = False
    questions: List[ExtractedQuestionPayload] = Field(default_factory=list)
