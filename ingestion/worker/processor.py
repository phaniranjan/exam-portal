from __future__ import annotations

import io
import logging
import threading
from typing import Any, Callable, Dict, List, Protocol, TypeVar

from PIL import Image

from worker.config import MAX_PDF_PAGES
from worker.gemini_extractor import GeminiExtractionError, sanitize_error_diagnostic
from worker.schemas import PageExtractionResult
from worker.validators import (
    InvalidPdfArtifactError,
    compute_text_fingerprint,
    crop_diagram_image,
    validate_and_flag_question,
    validate_pdf_bytes,
)

logger = logging.getLogger("exam-portal-ingestion")
_T = TypeVar("_T")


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


def default_count_pdf_pages(pdf_bytes: bytes) -> int:
    from pdf2image import pdfinfo_from_bytes
    from pdf2image.exceptions import PDFPageCountError, PDFSyntaxError

    try:
        info = pdfinfo_from_bytes(pdf_bytes)
    except (PDFPageCountError, PDFSyntaxError) as exc:
        raise InvalidPdfArtifactError(f"Unable to inspect PDF page count: {exc}") from exc

    raw_pages = info.get("Pages") if isinstance(info, dict) else None
    try:
        pages = int(raw_pages)
    except (TypeError, ValueError) as exc:
        raise InvalidPdfArtifactError("PDF metadata did not contain a valid page count.") from exc

    if pages < 1:
        raise InvalidPdfArtifactError("PDF contains zero pages.")
    return pages


def default_render_pdf_page(pdf_bytes: bytes, page_number: int, dpi: int = 200) -> Image.Image:
    from pdf2image import convert_from_bytes
    from pdf2image.exceptions import PDFPageCountError, PDFSyntaxError

    try:
        images = convert_from_bytes(
            pdf_bytes,
            dpi=dpi,
            first_page=page_number,
            last_page=page_number,
        )
    except (PDFPageCountError, PDFSyntaxError) as exc:
        raise InvalidPdfArtifactError(f"Corrupt PDF page {page_number}: {exc}") from exc

    if not images:
        raise InvalidPdfArtifactError(f"Rendered PDF returned zero images for page {page_number}.")
    return images[0]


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
        max_pdf_pages: int = MAX_PDF_PAGES,
        heartbeat_interval_seconds: float | None = None,
        count_pages_fn: Callable[[bytes], int] = default_count_pdf_pages,
        render_page_fn: Callable[[bytes, int, int], Image.Image] = default_render_pdf_page,
    ) -> None:
        self._db = db
        self._storage = storage
        self._extractor = extractor
        self._worker_id = worker_id
        self._artifacts_bucket = artifacts_bucket
        self._lease_seconds = lease_seconds
        self._backoff_base_seconds = backoff_base_seconds
        self._pdf_dpi = pdf_dpi
        self._max_pdf_pages = max_pdf_pages
        if heartbeat_interval_seconds is not None:
            self._heartbeat_interval_seconds = max(0.01, float(heartbeat_interval_seconds))
        else:
            self._heartbeat_interval_seconds = max(0.05, min(30.0, float(lease_seconds) / 3.0))
        self._count_pages_fn = count_pages_fn
        self._render_page_fn = render_page_fn

    def _safe_fail_job(
        self,
        job_id: str,
        error_code: str,
        error_message: str,
        retryable: bool,
        backoff_seconds: int,
    ) -> Dict[str, Any]:
        sanitized_message = sanitize_error_diagnostic(error_message, max_length=1000)
        try:
            return self._db.fail_job(
                job_id=job_id,
                worker_id=self._worker_id,
                error_code=error_code,
                error_message=sanitized_message,
                retryable=retryable,
                backoff_seconds=backoff_seconds,
            )
        except Exception as db_exc:
            logger.exception(
                "Database error while recording fail_job for %s (%s); job will rely on lease expiry recovery: %s",
                job_id,
                error_code,
                sanitize_error_diagnostic(str(db_exc)),
            )
            return {
                "ok": False,
                "jobId": job_id,
                "errorCode": error_code,
                "errorMessage": sanitized_message,
                "leaseRecovery": True,
            }

    def _run_with_heartbeat(
        self,
        job_id: str,
        operation: Callable[[], _T],
    ) -> tuple[_T, bool, Any]:
        stop_event = threading.Event()
        lease_state: Dict[str, Any] = {"lost": False, "status": None}

        def _beat() -> None:
            while not stop_event.wait(self._heartbeat_interval_seconds):
                try:
                    hb = self._db.heartbeat_job(job_id, self._worker_id, self._lease_seconds)
                    if not hb.get("ok"):
                        lease_state["lost"] = True
                        lease_state["status"] = hb.get("status")
                        break
                except Exception as exc:
                    logger.warning(
                        "Transient heartbeat error on job %s: %s",
                        job_id,
                        sanitize_error_diagnostic(str(exc)),
                    )

        beat_thread = threading.Thread(
            target=_beat,
            name=f"heartbeat-{job_id[:8]}",
            daemon=True,
        )
        beat_thread.start()
        try:
            result = operation()
            return result, bool(lease_state["lost"]), lease_state["status"]
        finally:
            stop_event.set()
            beat_thread.join(timeout=5.0)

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
        retry_backoff = self._backoff_base_seconds * (2 ** max(0, attempt_count - 1))

        try:
            def _download_and_inspect() -> tuple[bytes, int]:
                raw_bytes = self._storage.download_private_object(
                    str(doc["storage_bucket"]),
                    str(doc["storage_object_path"]),
                )
                validate_pdf_bytes(raw_bytes, expected_sha256=str(doc["sha256_checksum"]))
                total_pages = int(self._count_pages_fn(raw_bytes))
                if total_pages < 1:
                    raise InvalidPdfArtifactError("PDF contains zero pages.")
                if total_pages > self._max_pdf_pages:
                    raise InvalidPdfArtifactError(
                        f"PDF page count ({total_pages}) exceeds maximum allowed {self._max_pdf_pages} pages."
                    )
                return raw_bytes, total_pages

            (pdf_bytes, page_count), lease_lost, lost_status = self._run_with_heartbeat(
                job_id, _download_and_inspect
            )
            if lease_lost:
                return {"cancelled": True, "jobId": job_id, "status": lost_status}
        except InvalidPdfArtifactError as exc:
            return self._safe_fail_job(
                job_id=job_id,
                error_code="INVALID_PDF",
                error_message=str(exc),
                retryable=False,
                backoff_seconds=self._backoff_base_seconds,
            )
        except Exception as exc:
            return self._safe_fail_job(
                job_id=job_id,
                error_code="TRANSIENT_DOWNLOAD_OR_INSPECT_ERROR",
                error_message=str(exc),
                retryable=True,
                backoff_seconds=retry_backoff,
            )

        draft_payloads: List[Dict[str, Any]] = []
        observed_pdf_kind = str(doc.get("pdf_kind", "UNKNOWN") or "UNKNOWN")

        for page_index in range(1, page_count + 1):
            hb = self._db.heartbeat_job(job_id, self._worker_id, self._lease_seconds)
            if not hb.get("ok"):
                return {"cancelled": True, "jobId": job_id, "status": hb.get("status")}

            page_img: Image.Image | None = None
            try:
                page_img, lease_lost, lost_status = self._run_with_heartbeat(
                    job_id,
                    lambda idx=page_index: self._render_page_fn(pdf_bytes, idx, self._pdf_dpi),
                )
                if lease_lost:
                    return {"cancelled": True, "jobId": job_id, "status": lost_status}
            except InvalidPdfArtifactError as exc:
                return self._safe_fail_job(
                    job_id=job_id,
                    error_code="INVALID_PDF",
                    error_message=str(exc),
                    retryable=False,
                    backoff_seconds=self._backoff_base_seconds,
                )
            except Exception as exc:
                return self._safe_fail_job(
                    job_id=job_id,
                    error_code="RENDER_ERROR",
                    error_message=str(exc),
                    retryable=True,
                    backoff_seconds=retry_backoff,
                )

            try:
                page_buf = io.BytesIO()
                page_img.save(page_buf, format="PNG")
                page_png_bytes = page_buf.getvalue()
                page_path = self._storage.upload_private_png(
                    self._artifacts_bucket,
                    f"{doc_id}/pages/page-{page_index}.png",
                    page_png_bytes,
                )

                extracted_page, lease_lost, lost_status = self._run_with_heartbeat(
                    job_id,
                    lambda payload=page_png_bytes, idx=page_index: self._extractor.extract_page(
                        page_png_bytes=payload,
                        page_number=idx,
                        exam_name=str(doc.get("exam_name") or "Entrance Exam"),
                        target_class=int(doc["target_class"]),
                        language_code=str(doc.get("language_code") or "en"),
                    ),
                )
                if lease_lost:
                    return {"cancelled": True, "jobId": job_id, "status": lost_status}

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
                                    "message": f"Diagram crop failed: {sanitize_error_diagnostic(str(crop_exc))}",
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
            except GeminiExtractionError as exc:
                return self._safe_fail_job(
                    job_id=job_id,
                    error_code=exc.error_code,
                    error_message=str(exc),
                    retryable=exc.retryable,
                    backoff_seconds=retry_backoff,
                )
            except Exception as exc:
                return self._safe_fail_job(
                    job_id=job_id,
                    error_code="EXTRACTION_TRANSIENT_ERROR",
                    error_message=str(exc),
                    retryable=True,
                    backoff_seconds=retry_backoff,
                )
            finally:
                if page_img is not None:
                    try:
                        page_img.close()
                    except Exception:
                        pass

        summary = {
            "pageCount": page_count,
            "totalDrafts": len(draft_payloads),
            "flaggedDrafts": sum(1 for d in draft_payloads if d["extractionFlags"]),
        }
        try:
            return self._db.complete_job(
                job_id=job_id,
                worker_id=self._worker_id,
                page_count=page_count,
                pdf_kind=observed_pdf_kind,
                extracted_questions=draft_payloads,
                extraction_summary=summary,
            )
        except Exception as exc:
            logger.exception(
                "Database completion failure on job %s: %s",
                job_id,
                sanitize_error_diagnostic(str(exc)),
            )
            return self._safe_fail_job(
                job_id=job_id,
                error_code="DB_COMPLETION_ERROR",
                error_message=str(exc),
                retryable=True,
                backoff_seconds=retry_backoff,
            )
