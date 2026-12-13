from __future__ import annotations

import io
from typing import Any, Callable, Dict, List, Protocol

from PIL import Image

from worker.schemas import PageExtractionResult
from worker.validators import (
    InvalidPdfArtifactError,
    compute_text_fingerprint,
    crop_diagram_image,
    validate_and_flag_question,
    validate_pdf_bytes,
)


class IngestionDbPort(Protocol):
    def reclaim_expired_leases(self, backoff_base_seconds: int = 60) -> int: ...
    def claim_next_job(self, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any] | None: ...
    def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]: ...
    def complete_job(
        self,
        job_id: str,
        worker_id: str,
        page_count: int,
        pdf_kind: str,
        extracted_questions: List[Dict[str, Any]],
        extraction_summary: Dict[str, Any],
    ) -> Dict[str, Any]: ...
    def fail_job(
        self,
        job_id: str,
        worker_id: str,
        error_code: str,
        error_message: str,
        retryable: bool = True,
        backoff_seconds: int = 60,
    ) -> Dict[str, Any]: ...


class StoragePort(Protocol):
    def download_private_object(self, bucket: str, object_path: str) -> bytes: ...
    def upload_private_png(self, bucket: str, object_path: str, png_bytes: bytes) -> str: ...


class ExtractorPort(Protocol):
    def extract_page(
        self,
        page_png_bytes: bytes,
        page_number: int,
        exam_name: str,
        target_class: int,
        language_code: str,
    ) -> PageExtractionResult: ...


def default_render_pdf_pages(pdf_bytes: bytes, dpi: int = 200) -> List[Image.Image]:
    from pdf2image import convert_from_bytes

    return convert_from_bytes(pdf_bytes, dpi=dpi)


class IngestionWorkerProcessor:
    def __init__(
        self,
        db: IngestionDbPort,
        storage: StoragePort,
        extractor: ExtractorPort,
        worker_id: str = "py-ingestion-worker-1",
        artifacts_bucket: str = "exam-ingestion-artifacts",
        lease_seconds: int = 300,
        backoff_base_seconds: int = 60,
        pdf_dpi: int = 200,
        render_pages_fn: Callable[[bytes, int], List[Image.Image]] = default_render_pdf_pages,
    ) -> None:
        self._db = db
        self._storage = storage
        self._extractor = extractor
        self._worker_id = worker_id
        self._artifacts_bucket = artifacts_bucket
        self._lease_seconds = lease_seconds
        self._backoff_base_seconds = backoff_base_seconds
        self._pdf_dpi = pdf_dpi
        self._render_pages_fn = render_pages_fn

    def process_next_job(self) -> Dict[str, Any] | None:
        self._db.reclaim_expired_leases(self._backoff_base_seconds)
        claimed = self._db.claim_next_job(self._worker_id, self._lease_seconds)
        if not claimed:
            return None

        job = claimed["job"]
        doc = claimed["sourceDocument"]
        job_id = str(job["id"])
        doc_id = str(doc["id"])
        attempt_count = int(job.get("attempt_count", 1))

        try:
            pdf_bytes = self._storage.download_private_object(
                str(doc["storage_bucket"]),
                str(doc["storage_object_path"]),
            )
            validate_pdf_bytes(pdf_bytes, expected_sha256=str(doc["sha256_checksum"]))
            page_images = self._render_pages_fn(pdf_bytes, self._pdf_dpi)
            if not page_images:
                raise InvalidPdfArtifactError("Rendered PDF contains zero pages.")
        except InvalidPdfArtifactError as exc:
            return self._db.fail_job(
                job_id=job_id,
                worker_id=self._worker_id,
                error_code="INVALID_PDF",
                error_message=str(exc),
                retryable=False,
                backoff_seconds=self._backoff_base_seconds,
            )
        except Exception as exc:
            backoff = self._backoff_base_seconds * (2 ** max(0, attempt_count - 1))
            return self._db.fail_job(
                job_id=job_id,
                worker_id=self._worker_id,
                error_code="TRANSIENT_DOWNLOAD_OR_RENDER_ERROR",
                error_message=str(exc)[:1000],
                retryable=True,
                backoff_seconds=backoff,
            )

        draft_payloads: List[Dict[str, Any]] = []
        observed_pdf_kind = str(doc.get("pdf_kind", "UNKNOWN") or "UNKNOWN")

        try:
            for page_index, page_img in enumerate(page_images, start=1):
                hb = self._db.heartbeat_job(job_id, self._worker_id, self._lease_seconds)
                if not hb.get("ok"):
                    return {"cancelled": True, "jobId": job_id, "status": hb.get("status")}

                page_buf = io.BytesIO()
                page_img.save(page_buf, format="PNG")
                page_png_bytes = page_buf.getvalue()
                page_path = self._storage.upload_private_png(
                    self._artifacts_bucket,
                    f"{doc_id}/pages/page-{page_index}.png",
                    page_png_bytes,
                )

                extracted_page = self._extractor.extract_page(
                    page_png_bytes=page_png_bytes,
                    page_number=page_index,
                    exam_name=str(doc.get("exam_name") or "Entrance Exam"),
                    target_class=int(doc["target_class"]),
                    language_code=str(doc.get("language_code") or "en"),
                )
                if observed_pdf_kind == "UNKNOWN" and extracted_page.pdf_kind != "UNKNOWN":
                    observed_pdf_kind = extracted_page.pdf_kind

                for q_item in extracted_page.questions:
                    flags, errors, advisory_conf = validate_and_flag_question(q_item)
                    cropped_diagram_path: str | None = None
                    if q_item.has_diagram and q_item.diagram_bbox is not None:
                        try:
                            crop_bytes = crop_diagram_image(page_img, q_item.diagram_bbox)
                            cropped_diagram_path = self._storage.upload_private_png(
                                self._artifacts_bucket,
                                f"{doc_id}/diagrams/p{page_index}-q{q_item.question_number}.png",
                                crop_bytes,
                            )
                        except Exception as crop_exc:
                            if "NEEDS_DIAGRAM_REVIEW" not in flags:
                                flags.append("NEEDS_DIAGRAM_REVIEW")
                            errors.append(
                                {
                                    "code": "NEEDS_DIAGRAM_REVIEW",
                                    "message": f"Diagram crop failed: {crop_exc}",
                                }
                            )

                    draft_payloads.append(
                        {
                            "sourcePage": page_index,
                            "questionNumber": q_item.question_number,
                            "pageImagePath": page_path,
                            "bbox": q_item.diagram_bbox.model_dump() if q_item.diagram_bbox else None,
                            "croppedDiagramPath": cropped_diagram_path,
                            "rawExtraction": q_item.model_dump(),
                            "questionText": q_item.question_text,
                            "options": q_item.options,
                            "suggestedCorrectOption": q_item.suggested_correct_option,
                            "suggestedMarks": q_item.suggested_marks,
                            "suggestedNegativeMarks": q_item.suggested_negative_marks,
                            "suggestedExplanation": q_item.suggested_explanation,
                            "passageText": q_item.passage_text,
                            "languageCode": q_item.language_code,
                            "suggestedTopicLabel": q_item.suggested_topic_label,
                            "suggestedDifficulty": q_item.suggested_difficulty,
                            "confidenceScore": advisory_conf,
                            "textFingerprint": compute_text_fingerprint(
                                q_item.question_text, q_item.options
                            ),
                            "extractionFlags": sorted(set(flags)),
                            "validationErrors": errors,
                        }
                    )
        except Exception as exc:
            backoff = self._backoff_base_seconds * (2 ** max(0, attempt_count - 1))
            return self._db.fail_job(
                job_id=job_id,
                worker_id=self._worker_id,
                error_code="EXTRACTION_TRANSIENT_ERROR",
                error_message=str(exc)[:1000],
                retryable=True,
                backoff_seconds=backoff,
            )

        summary = {
            "pageCount": len(page_images),
            "totalDrafts": len(draft_payloads),
            "flaggedDrafts": sum(1 for d in draft_payloads if d["extractionFlags"]),
        }
        return self._db.complete_job(
            job_id=job_id,
            worker_id=self._worker_id,
            page_count=len(page_images),
            pdf_kind=observed_pdf_kind,
            extracted_questions=draft_payloads,
            extraction_summary=summary,
        )
