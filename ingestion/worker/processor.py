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
    aggregate_document_pdf_kind,
    assess_page_scan_legibility,
    compute_text_fingerprint,
    crop_diagram_image,
    evaluate_advisory_taxonomy,
    infer_conservative_page_pdf_kind,
    validate_and_flag_question,
    validate_document_drafts,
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


class _JobLeaseSession:
    """Single-flight bounded lease heartbeat state machine scoped to one claimed job."""

    def __init__(
        self,
        db: IngestionDbPort,
        job_id: str,
        worker_id: str,
        lease_seconds: int,
        heartbeat_interval_seconds: float,
        heartbeat_timeout_seconds: float,
    ) -> None:
        self._db = db
        self._job_id = job_id
        self._worker_id = worker_id
        self._lease_seconds = lease_seconds
        self._interval = max(0.005, float(heartbeat_interval_seconds))
        self._timeout = max(0.01, float(heartbeat_timeout_seconds))
        self._stop_event = threading.Event()
        self.abort_event = threading.Event()
        self._call_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._state_cv = threading.Condition(self._state_lock)
        self.aborted = False
        self.reason: str | None = None
        self.status: Any = None
        self.error_message: str | None = None
        self.cleanup_timed_out = False
        self._closed = False
        self._in_flight_heartbeat = False
        self._in_flight_call_thread: threading.Thread | None = None
        self._sched_thread: threading.Thread | None = None

    def start(self) -> None:
        with self._state_lock:
            if self._closed or self.aborted or self._sched_thread is not None:
                return
            self._sched_thread = threading.Thread(
                target=self._run_loop,
                name=f"heartbeat-sched-{self._job_id[:8]}",
                daemon=True,
            )
            self._sched_thread.start()

    def _mark_aborted_locked(
        self,
        reason: str,
        error_message: str | None = None,
        status: Any = None,
    ) -> None:
        if not self.aborted:
            self.aborted = True
            self.reason = reason
            self.status = status
            self.error_message = (
                sanitize_error_diagnostic(error_message, max_length=1000)
                if error_message
                else None
            )
        self._stop_event.set()
        self.abort_event.set()
        self._state_cv.notify_all()

    def _mark_aborted(
        self,
        reason: str,
        error_message: str | None = None,
        status: Any = None,
    ) -> None:
        with self._state_lock:
            self._mark_aborted_locked(reason, error_message=error_message, status=status)

    def is_aborted(self) -> bool:
        with self._state_lock:
            return self.aborted

    def request_abort(
        self,
        reason: str = "cancelled",
        error_message: str | None = "Worker job aborted by cancellation.",
    ) -> None:
        self._mark_aborted(reason, error_message=error_message)

    def ensure_healthy_at_boundary(self) -> bool:
        """
        Synchronize with any active in-flight heartbeat check or abort signal
        before crossing a page boundary or entering finalization.
        Fails closed if an in-flight heartbeat cannot settle within budget.
        """
        wait_budget = max(0.1, self._timeout + 0.25)
        with self._state_cv:
            if self.aborted or self._closed:
                return False
            if self._in_flight_heartbeat:
                settled = self._state_cv.wait_for(
                    lambda: self.aborted or self._closed or not self._in_flight_heartbeat,
                    timeout=wait_budget,
                )
                if not settled:
                    self._mark_aborted_locked(
                        "heartbeat_timeout",
                        error_message=(
                            f"In-flight heartbeat for job {self._job_id} did not settle within "
                            f"{wait_budget:.2f}s boundary budget."
                        ),
                    )
                    return False
            return not self.aborted and not self._closed

    def _invoke_heartbeat_once(self) -> bool:
        """Execute at most one non-overlapping bounded heartbeat_job call."""
        acquired = self._call_lock.acquire(blocking=False)
        if not acquired:
            return False

        try:
            with self._state_lock:
                if (
                    self.aborted
                    or self._closed
                    or (
                        self._in_flight_call_thread is not None
                        and self._in_flight_call_thread.is_alive()
                    )
                ):
                    return False
                self._in_flight_heartbeat = True

            done = threading.Event()
            outcome: Dict[str, Any] = {}

            def _call() -> None:
                try:
                    outcome["result"] = self._db.heartbeat_job(
                        self._job_id, self._worker_id, self._lease_seconds
                    )
                except Exception as exc:
                    outcome["error"] = exc
                finally:
                    done.set()

            call_thread = threading.Thread(
                target=_call,
                name=f"heartbeat-call-{self._job_id[:8]}",
                daemon=True,
            )
            self._in_flight_call_thread = call_thread
            call_thread.start()

            completed = done.wait(timeout=self._timeout)
            if not completed:
                msg = (
                    f"Lease heartbeat for job {self._job_id} exceeded timeout "
                    f"({self._timeout:.2f}s); halting job to protect lease ownership."
                )
                logger.error(msg)
                with self._state_cv:
                    self._mark_aborted_locked("heartbeat_timeout", error_message=msg)
                    self._in_flight_heartbeat = False
                    self._state_cv.notify_all()
                return False

            call_thread.join(timeout=0.5)
            if call_thread.is_alive():
                with self._state_cv:
                    self.cleanup_timed_out = True
                    self._mark_aborted_locked(
                        "heartbeat_timeout",
                        error_message=f"Heartbeat thread remained active after completion signal for job {self._job_id}.",
                    )
                    self._in_flight_heartbeat = False
                    self._state_cv.notify_all()
                return False
            self._in_flight_call_thread = None

            if "error" in outcome:
                exc = outcome["error"]
                diag = sanitize_error_diagnostic(str(exc))
                logger.warning(
                    "Heartbeat failure on job %s; stopping processing to avoid stale lease execution: %s",
                    self._job_id,
                    diag,
                )
                with self._state_cv:
                    self._mark_aborted_locked(
                        "heartbeat_error", error_message=f"Heartbeat failed: {diag}"
                    )
                    self._in_flight_heartbeat = False
                    self._state_cv.notify_all()
                return False

            hb = outcome.get("result") or {}
            if not hb.get("ok"):
                logger.warning(
                    "Lease ownership lost on job %s (status=%s); stopping worker immediately.",
                    self._job_id,
                    hb.get("status"),
                )
                with self._state_cv:
                    self._mark_aborted_locked(
                        "lease_lost",
                        error_message=f"Lease ownership lost (status={hb.get('status')}).",
                        status=hb.get("status"),
                    )
                    self._in_flight_heartbeat = False
                    self._state_cv.notify_all()
                return False

            with self._state_cv:
                aborted_after = self.aborted or self._closed
                self._in_flight_heartbeat = False
                self._state_cv.notify_all()
                return not aborted_after
        finally:
            with self._state_cv:
                self._in_flight_heartbeat = False
                self._state_cv.notify_all()
            self._call_lock.release()

    def _run_loop(self) -> None:
        while not self._stop_event.wait(self._interval):
            with self._state_lock:
                if self.aborted or self._closed:
                    break
            if not self._invoke_heartbeat_once():
                break

    def _stop_scheduler_and_pending_beats(self) -> None:
        self._stop_event.set()
        cleanup_budget = max(0.5, self._timeout + 0.5)
        if self._sched_thread is not None:
            self._sched_thread.join(timeout=cleanup_budget)
            if self._sched_thread.is_alive():
                with self._state_cv:
                    self.cleanup_timed_out = True
                    logger.error(
                        "Heartbeat scheduler thread for job %s did not terminate within %.2fs cleanup budget.",
                        self._job_id,
                        cleanup_budget,
                    )
                    self._mark_aborted_locked(
                        "heartbeat_timeout",
                        error_message="Heartbeat scheduler thread exceeded cleanup timeout.",
                    )
            else:
                self._sched_thread = None

        call_thread = self._in_flight_call_thread
        if call_thread is not None:
            call_thread.join(timeout=cleanup_budget)
            if call_thread.is_alive():
                with self._state_cv:
                    self.cleanup_timed_out = True
                    logger.error(
                        "Heartbeat call thread for job %s remained alive past %.2fs cleanup budget.",
                        self._job_id,
                        cleanup_budget,
                    )
                    self._mark_aborted_locked(
                        "heartbeat_timeout",
                        error_message="Heartbeat call thread remained active past cleanup timeout.",
                    )
                    self._in_flight_heartbeat = False
                    self._state_cv.notify_all()
            else:
                self._in_flight_call_thread = None

    def verify_and_stop_before_complete(self) -> bool:
        """Stop periodic beats cleanly, run a bounded final heartbeat check, and join all threads before returning."""
        self._stop_scheduler_and_pending_beats()
        with self._state_lock:
            if self._closed or self.aborted or self.cleanup_timed_out:
                should_abort = True
            else:
                should_abort = False
        if should_abort:
            self.close()
            return False
        try:
            ok = self._invoke_heartbeat_once()
        finally:
            self.close()
        with self._state_lock:
            return bool(ok and not self.aborted and not self.cleanup_timed_out)

    def close(self) -> None:
        with self._state_cv:
            self._closed = True
            self._stop_event.set()
            self._state_cv.notify_all()
        self._stop_scheduler_and_pending_beats()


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
        heartbeat_timeout_seconds: float = 10.0,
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
            self._heartbeat_interval_seconds = max(0.005, float(heartbeat_interval_seconds))
        else:
            self._heartbeat_interval_seconds = max(0.05, min(30.0, float(lease_seconds) / 3.0))
        self._heartbeat_timeout_seconds = max(0.01, float(heartbeat_timeout_seconds))
        self._count_pages_fn = count_pages_fn
        self._render_page_fn = render_page_fn
        self._active_lease_session: _JobLeaseSession | None = None

    @property
    def current_lease_abort_event(self) -> threading.Event | None:
        session = self._active_lease_session
        return session.abort_event if session is not None else None

    def is_aborted(self) -> bool:
        with self._state_lock:
            return self.aborted

    def request_abort(
        self,
        reason: str = "cancelled",
        error_message: str | None = "Worker job aborted by cancellation.",
    ) -> None:
        session = self._active_lease_session
        if session is not None:
            session.request_abort(reason=reason, error_message=error_message)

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

    def _abort_response(
        self,
        job_id: str,
        lease: _JobLeaseSession,
        retry_backoff: int,
    ) -> Dict[str, Any]:
        if lease.reason == "lease_lost":
            return {
                "cancelled": True,
                "leaseLost": True,
                "jobId": job_id,
                "status": lease.status,
                "heartbeatCleanupTimedOut": lease.cleanup_timed_out,
            }

        if lease.reason == "cancelled":
            return {
                "cancelled": True,
                "leaseLost": False,
                "jobId": job_id,
                "reason": "cancelled",
                "heartbeatCleanupTimedOut": lease.cleanup_timed_out,
            }

        error_code = (
            "HEARTBEAT_TIMEOUT" if lease.reason == "heartbeat_timeout" else "HEARTBEAT_FAILURE"
        )
        res = self._safe_fail_job(
            job_id=job_id,
            error_code=error_code,
            error_message=lease.error_message or "Worker lease heartbeat failed.",
            retryable=True,
            backoff_seconds=retry_backoff,
        )
        if lease.cleanup_timed_out and isinstance(res, dict):
            return {**res, "heartbeatCleanupTimedOut": True}
        return res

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
        supported_taxonomy = doc.get("supportedTaxonomy") if isinstance(doc, dict) else None

        lease = _JobLeaseSession(
            db=self._db,
            job_id=job_id,
            worker_id=self._worker_id,
            lease_seconds=self._lease_seconds,
            heartbeat_interval_seconds=self._heartbeat_interval_seconds,
            heartbeat_timeout_seconds=self._heartbeat_timeout_seconds,
        )
        self._active_lease_session = lease
        lease.start()

        try:
            try:
                if not lease.ensure_healthy_at_boundary():
                    return self._abort_response(job_id, lease, retry_backoff)

                pdf_bytes = self._storage.download_private_object(
                    str(doc["storage_bucket"]),
                    str(doc["storage_object_path"]),
                )
                if not lease.ensure_healthy_at_boundary():
                    return self._abort_response(job_id, lease, retry_backoff)

                validate_pdf_bytes(pdf_bytes, expected_sha256=str(doc["sha256_checksum"]))
                page_count = int(self._count_pages_fn(pdf_bytes))
                if page_count < 1:
                    raise InvalidPdfArtifactError("PDF contains zero pages.")
                if page_count > self._max_pdf_pages:
                    raise InvalidPdfArtifactError(
                        f"PDF page count ({page_count}) exceeds maximum allowed {self._max_pdf_pages} pages."
                    )
                if not lease.ensure_healthy_at_boundary():
                    return self._abort_response(job_id, lease, retry_backoff)
            except InvalidPdfArtifactError as exc:
                if not lease.ensure_healthy_at_boundary():
                    return self._abort_response(job_id, lease, retry_backoff)
                return self._safe_fail_job(
                    job_id=job_id,
                    error_code="INVALID_PDF",
                    error_message=str(exc),
                    retryable=False,
                    backoff_seconds=self._backoff_base_seconds,
                )
            except Exception as exc:
                if not lease.ensure_healthy_at_boundary():
                    return self._abort_response(job_id, lease, retry_backoff)
                return self._safe_fail_job(
                    job_id=job_id,
                    error_code="TRANSIENT_DOWNLOAD_OR_INSPECT_ERROR",
                    error_message=str(exc),
                    retryable=True,
                    backoff_seconds=retry_backoff,
                )

            draft_payloads: List[Dict[str, Any]] = []
            page_kinds: List[str] = []
            page_summaries: List[Dict[str, Any]] = []

            for page_index in range(1, page_count + 1):
                if not lease.ensure_healthy_at_boundary():
                    return self._abort_response(job_id, lease, retry_backoff)

                page_img: Image.Image | None = None
                try:
                    page_img = self._render_page_fn(pdf_bytes, page_index, self._pdf_dpi)
                except InvalidPdfArtifactError as exc:
                    if not lease.ensure_healthy_at_boundary():
                        return self._abort_response(job_id, lease, retry_backoff)
                    return self._safe_fail_job(
                        job_id=job_id,
                        error_code="INVALID_PDF",
                        error_message=str(exc),
                        retryable=False,
                        backoff_seconds=self._backoff_base_seconds,
                    )
                except Exception as exc:
                    if not lease.ensure_healthy_at_boundary():
                        return self._abort_response(job_id, lease, retry_backoff)
                    return self._safe_fail_job(
                        job_id=job_id,
                        error_code="RENDER_ERROR",
                        error_message=str(exc),
                        retryable=True,
                        backoff_seconds=retry_backoff,
                    )

                if not lease.ensure_healthy_at_boundary():
                    try:
                        page_img.close()
                    except Exception:
                        pass
                    return self._abort_response(job_id, lease, retry_backoff)

                try:
                    page_buf = io.BytesIO()
                    page_img.save(page_buf, format="PNG")
                    page_png_bytes = page_buf.getvalue()
                    page_path = self._storage.upload_private_png(
                        self._artifacts_bucket,
                        f"{doc_id}/pages/page-{page_index}.png",
                        page_png_bytes,
                    )
                    if not lease.ensure_healthy_at_boundary():
                        return self._abort_response(job_id, lease, retry_backoff)

                    extracted_page = self._extractor.extract_page(
                        page_png_bytes=page_png_bytes,
                        page_number=page_index,
                        exam_name=str(doc.get("exam_name") or "Entrance Exam"),
                        target_class=int(doc["target_class"]),
                        language_code=str(doc.get("language_code") or "en"),
                    )
                    if not lease.ensure_healthy_at_boundary():
                        return self._abort_response(job_id, lease, retry_backoff)

                    with Image.open(io.BytesIO(page_png_bytes)) as decoded_page_img:
                        decoded_page_img.load()
                        effective_page_kind, page_pdf_evidence = infer_conservative_page_pdf_kind(
                            decoded_page_img, extracted_page.pdf_kind
                        )
                        page_kinds.append(effective_page_kind)

                        total_chars = sum(
                            len(q.question_text.strip())
                            + sum(len(str(v).strip()) for v in q.options.values())
                            for q in extracted_page.questions
                        )
                        scan_assessment = assess_page_scan_legibility(
                            decoded_page_img,
                            extracted_question_count=len(extracted_page.questions),
                            total_extracted_chars=total_chars,
                            pdf_kind=effective_page_kind,
                        )
                    page_summaries.append(
                        {
                            "pageNumber": page_index,
                            "pagePdfKind": effective_page_kind,
                            "questionCount": len(extracted_page.questions),
                            "hasIncompleteTrailingFragment": bool(
                                extracted_page.has_incomplete_trailing_fragment
                            ),
                            "scanFlags": scan_assessment["flags"],
                            "scanMetrics": scan_assessment["metrics"],
                            "pdfEvidence": page_pdf_evidence,
                        }
                    )

                    for q_item in extracted_page.questions:
                        cropped_diagram_path: str | None = None
                        crop_bytes: bytes | None = None
                        crop_error_msg: str | None = None
                        if q_item.has_diagram and q_item.diagram_bbox is not None:
                            try:
                                crop_bytes = crop_diagram_image(page_img, q_item.diagram_bbox)
                                cropped_diagram_path = self._storage.upload_private_png(
                                    self._artifacts_bucket,
                                    f"{doc_id}/diagrams/p{page_index}-q{q_item.question_number}.png",
                                    crop_bytes,
                                )
                            except Exception as crop_exc:
                                crop_error_msg = sanitize_error_diagnostic(str(crop_exc))

                        flags, errors, advisory_conf = validate_and_flag_question(
                            q_item,
                            source_page=page_index,
                            total_pages=page_count,
                            page_image_path=page_path,
                            cropped_diagram_bytes=crop_bytes,
                        )
                        if crop_error_msg is not None:
                            if "NEEDS_DIAGRAM_REVIEW" not in flags:
                                flags.append("NEEDS_DIAGRAM_REVIEW")
                            errors.append(
                                {
                                    "code": "NEEDS_DIAGRAM_REVIEW",
                                    "severity": "error",
                                    "field": "cropped_diagram_path",
                                    "message": f"Diagram crop failed: {crop_error_msg}",
                                }
                            )

                        # Merge measurable page scan-legibility flags (separate from AI confidence)
                        for s_flag in scan_assessment["flags"]:
                            if s_flag not in flags:
                                flags.append(s_flag)
                        for s_issue in scan_assessment["issues"]:
                            errors.append(s_issue)

                        advisory_taxonomy = evaluate_advisory_taxonomy(
                            q_item, supported_taxonomy=supported_taxonomy
                        )
                        for t_flag in advisory_taxonomy["flags"]:
                            if t_flag not in flags:
                                flags.append(t_flag)
                        for t_issue in advisory_taxonomy["issues"]:
                            errors.append(t_issue)

                        if q_item.has_diagram and cropped_diagram_path is None:
                            advisory_conf = min(advisory_conf, 0.75)

                        raw_payload = q_item.model_dump()
                        raw_payload["pagePdfKind"] = effective_page_kind
                        raw_payload["pagePdfEvidence"] = page_pdf_evidence
                        raw_payload["scanMetrics"] = scan_assessment["metrics"]
                        raw_payload["advisoryTaxonomy"] = advisory_taxonomy

                        draft_payloads.append(
                            {
                                "sourcePage": page_index,
                                "questionNumber": q_item.question_number,
                                "pageImagePath": page_path,
                                "bbox": q_item.diagram_bbox.model_dump() if q_item.diagram_bbox else None,
                                "croppedDiagramPath": cropped_diagram_path,
                                "rawExtraction": raw_payload,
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
                    if not lease.ensure_healthy_at_boundary():
                        return self._abort_response(job_id, lease, retry_backoff)
                    return self._safe_fail_job(
                        job_id=job_id,
                        error_code=exc.error_code,
                        error_message=str(exc),
                        retryable=exc.retryable,
                        backoff_seconds=retry_backoff,
                    )
                except Exception as exc:
                    if not lease.ensure_healthy_at_boundary():
                        return self._abort_response(job_id, lease, retry_backoff)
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

            if not lease.verify_and_stop_before_complete():
                return self._abort_response(job_id, lease, retry_backoff)

            observed_pdf_kind, pdf_kind_breakdown = aggregate_document_pdf_kind(page_kinds)
            if observed_pdf_kind == "UNKNOWN" and str(doc.get("pdf_kind", "")).upper() in (
                "DIGITAL",
                "SCANNED",
                "MIXED",
            ):
                observed_pdf_kind = str(doc["pdf_kind"]).upper()

            doc_summary = validate_document_drafts(
                draft_payloads,
                page_count=page_count,
                page_summaries=page_summaries,
            )
            summary = {
                **doc_summary,
                "pdfKindBreakdown": pdf_kind_breakdown,
                "scanLegibilitySummary": {
                    "lowLegibilityPages": doc_summary["lowLegibilityPages"],
                    "pagesWithZeroQuestions": doc_summary["pagesWithZeroQuestions"],
                },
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
                if lease.is_aborted():
                    return self._abort_response(job_id, lease, retry_backoff)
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
        finally:
            lease.close()
            self._active_lease_session = None
