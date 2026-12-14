import hashlib
import json
from types import SimpleNamespace
from typing import Any, Dict, List

from PIL import Image

from worker.gemini_extractor import GeminiPageExtractor
from worker.processor import IngestionWorkerProcessor


class FakeInteractionsClient:
    def __init__(self, response_payload: Dict[str, Any]) -> None:
        self.calls: List[Dict[str, Any]] = []
        self._payload = response_payload
        self.interactions = self

    def create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        return SimpleNamespace(output_text=json.dumps(self._payload))


class FakeDb:
    def __init__(self, job_payload: Dict[str, Any] | None) -> None:
        self._job_payload = job_payload
        self.reclaimed = 0
        self.completed_calls: List[Dict[str, Any]] = []
        self.failed_calls: List[Dict[str, Any]] = []

    def reclaim_expired_leases(self, backoff_base_seconds: int = 60) -> int:
        self.reclaimed += 1
        return 0

    def claim_next_job(self, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any] | None:
        job = self._job_payload
        self._job_payload = None
        return job

    def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
        return {"ok": True, "status": "PROCESSING"}

    def complete_job(
        self,
        job_id: str,
        worker_id: str,
        page_count: int,
        pdf_kind: str,
        extracted_questions: List[Dict[str, Any]],
        extraction_summary: Dict[str, Any],
    ) -> Dict[str, Any]:
        record = {
            "job_id": job_id,
            "worker_id": worker_id,
            "page_count": page_count,
            "pdf_kind": pdf_kind,
            "extracted_questions": extracted_questions,
            "extraction_summary": extraction_summary,
        }
        self.completed_calls.append(record)
        return {"job": {"id": job_id, "status": "EXTRACTED"}, "insertedCount": len(extracted_questions)}

    def fail_job(
        self,
        job_id: str,
        worker_id: str,
        error_code: str,
        error_message: str,
        retryable: bool = True,
        backoff_seconds: int = 60,
    ) -> Dict[str, Any]:
        record = {
            "job_id": job_id,
            "error_code": error_code,
            "error_message": error_message,
            "retryable": retryable,
            "backoff_seconds": backoff_seconds,
        }
        self.failed_calls.append(record)
        return {"job": {"id": job_id, "status": "QUEUED" if retryable else "FAILED"}}


class FakeStorage:
    def __init__(self, pdf_bytes: bytes) -> None:
        self._pdf_bytes = pdf_bytes
        self.uploaded_paths: List[str] = []

    def download_private_object(self, bucket: str, object_path: str) -> bytes:
        return self._pdf_bytes

    def upload_private_png(self, bucket: str, object_path: str, png_bytes: bytes) -> str:
        self.uploaded_paths.append(f"{bucket}/{object_path}")
        return object_path


def test_gemini_extractor_uses_gemini_3_8_flash_interactions_and_pydantic_validation() -> None:
    client = FakeInteractionsClient(
        {
            "pdf_kind": "SCANNED",
            "questions": [
                {
                    "question_number": 1,
                    "question_text": "What is the value of $2 + 3$?",
                    "options": {"A": "4", "B": "5", "C": "6", "D": "7"},
                    "suggested_correct_option": "B",
                    "confidence_score": 0.95,
                    "has_diagram": False,
                }
            ],
        }
    )
    extractor = GeminiPageExtractor(api_key="test-key", model="gemini-3.8-flash", client=client)
    res = extractor.extract_page(
        page_png_bytes=b"fake-png",
        page_number=1,
        exam_name="AISSEE",
        target_class=6,
        language_code="en",
    )
    assert client.calls[0]["model"] == "gemini-3.8-flash"
    assert client.calls[0]["store"] is False
    assert client.calls[0]["response_format"]["mime_type"] == "application/json"
    assert res.questions[0].question_number == 1


def test_worker_processor_extracts_page_and_diagram_as_untrusted_drafts_without_auto_publish() -> None:
    pdf_bytes = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()
    db = FakeDb(
        {
            "job": {"id": "job-1", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-1",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/doc-1.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
                "pdf_kind": "UNKNOWN",
            },
        }
    )
    storage = FakeStorage(pdf_bytes)
    fake_client = FakeInteractionsClient(
        {
            "pdf_kind": "SCANNED",
            "questions": [
                {
                    "question_number": 1,
                    "question_text": "Identify the triangle perimeter.",
                    "options": {"A": "10", "B": "12", "C": "14", "D": "16"},
                    "suggested_correct_option": "B",
                    "confidence_score": 0.97,
                    "has_diagram": True,
                    "diagram_bbox": {"ymin": 100, "xmin": 100, "ymax": 500, "xmax": 500},
                }
            ],
        }
    )
    extractor = GeminiPageExtractor(api_key="test-key", model="gemini-3.8-flash", client=fake_client)
    processor = IngestionWorkerProcessor(
        db=db,
        storage=storage,
        extractor=extractor,
        worker_id="py-worker-1",
        count_pages_fn=lambda _raw: 1,
        render_page_fn=lambda _raw, _page, _dpi: Image.new("RGB", (800, 800), color="white"),
    )

    result = processor.process_next_job()
    assert result is not None
    assert result["insertedCount"] == 1
    assert len(db.completed_calls) == 1
    draft = db.completed_calls[0]["extracted_questions"][0]
    assert draft["croppedDiagramPath"] == "doc-1/diagrams/p1-q1.png"
    assert draft["pageImagePath"] == "doc-1/pages/page-1.png"
    assert "exam-ingestion-artifacts/doc-1/pages/page-1.png" in storage.uploaded_paths
    assert "exam-ingestion-artifacts/doc-1/diagrams/p1-q1.png" in storage.uploaded_paths


def test_worker_processor_isolates_invalid_pdf_without_retrying_and_backs_off_transient_errors() -> None:
    corrupt_db = FakeDb(
        {
            "job": {"id": "job-bad", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-bad",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/bad.pdf",
                "sha256_checksum": "a" * 64,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )
    corrupt_proc = IngestionWorkerProcessor(
        db=corrupt_db,
        storage=FakeStorage(b"corrupt-non-pdf-bytes"),
        extractor=GeminiPageExtractor(api_key="k", client=FakeInteractionsClient({"pdf_kind": "UNKNOWN", "questions": []})),
    )
    res_bad = corrupt_proc.process_next_job()
    assert res_bad is not None
    assert corrupt_db.failed_calls[0]["retryable"] is False
    assert corrupt_db.failed_calls[0]["error_code"] == "INVALID_PDF"

    class BrokenGemini:
        def extract_page(self, **_kwargs: Any) -> Any:
            raise TimeoutError("Gemini API temporary rate limit")

    good_pdf = b"%PDF-1.7\n%%EOF"
    transient_db = FakeDb(
        {
            "job": {"id": "job-retry", "attempt_count": 2},
            "sourceDocument": {
                "id": "doc-retry",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/retry.pdf",
                "sha256_checksum": hashlib.sha256(good_pdf).hexdigest(),
                "target_class": 6,
                "language_code": "en",
            },
        }
    )
    transient_proc = IngestionWorkerProcessor(
        db=transient_db,
        storage=FakeStorage(good_pdf),
        extractor=BrokenGemini(),
        backoff_base_seconds=60,
        count_pages_fn=lambda _raw: 1,
        render_page_fn=lambda _raw, _page, _dpi: Image.new("RGB", (400, 400), color="white"),
    )
    res_retry = transient_proc.process_next_job()
    assert res_retry is not None
    assert transient_db.failed_calls[0]["retryable"] is True
    assert transient_db.failed_calls[0]["backoff_seconds"] == 120


def test_worker_rejects_pdf_exceeding_300_pages_before_rendering() -> None:
    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()
    db = FakeDb(
        {
            "job": {"id": "job-301", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-301",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/doc-301.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )
    render_calls = 0

    def fail_if_rendered(_raw: bytes, _page: int, _dpi: int) -> Image.Image:
        nonlocal render_calls
        render_calls += 1
        return Image.new("RGB", (100, 100), color="white")

    proc = IngestionWorkerProcessor(
        db=db,
        storage=FakeStorage(pdf_bytes),
        extractor=GeminiPageExtractor(
            api_key="k",
            client=FakeInteractionsClient({"pdf_kind": "SCANNED", "questions": []}),
        ),
        count_pages_fn=lambda _raw: 301,
        render_page_fn=fail_if_rendered,
    )
    res = proc.process_next_job()
    assert res is not None
    assert render_calls == 0
    assert db.failed_calls[0]["retryable"] is False
    assert db.failed_calls[0]["error_code"] == "INVALID_PDF"
    assert "300" in db.failed_calls[0]["error_message"]


def test_worker_uses_bounded_pagewise_rendering() -> None:
    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()
    db = FakeDb(
        {
            "job": {"id": "job-bounded", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-bounded",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/bounded.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )
    open_images = 0
    max_open_images = 0
    rendered_pages: List[int] = []

    class TrackingImage(Image.Image):
        def __init__(self, inner: Image.Image) -> None:
            self._inner = inner

        @property
        def width(self) -> int:
            return self._inner.width

        @property
        def height(self) -> int:
            return self._inner.height

        def save(self, fp: Any, format: str | None = None, **params: Any) -> None:
            self._inner.save(fp, format=format, **params)

        def crop(self, box: Any = None) -> Image.Image:
            return self._inner.crop(box)

        def close(self) -> None:
            nonlocal open_images
            open_images -= 1
            self._inner.close()

    def render_one_page(_raw: bytes, page_number: int, _dpi: int) -> Any:
        nonlocal open_images, max_open_images
        rendered_pages.append(page_number)
        open_images += 1
        max_open_images = max(max_open_images, open_images)
        return TrackingImage(Image.new("RGB", (200, 200), color="white"))

    proc = IngestionWorkerProcessor(
        db=db,
        storage=FakeStorage(pdf_bytes),
        extractor=GeminiPageExtractor(
            api_key="k",
            client=FakeInteractionsClient({"pdf_kind": "SCANNED", "questions": []}),
        ),
        count_pages_fn=lambda _raw: 4,
        render_page_fn=render_one_page,
    )
    res = proc.process_next_job()
    assert res is not None
    assert rendered_pages == [1, 2, 3, 4]
    assert max_open_images == 1
    assert open_images == 0
    assert db.completed_calls[0]["page_count"] == 4


def test_worker_handles_render_failure_and_db_completion_failure_without_crashing() -> None:
    import pytest
    from worker.__main__ import run_worker_loop

    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()

    # Rendering failure -> handled via fail_job (retryable)
    render_fail_db = FakeDb(
        {
            "job": {"id": "job-render-err", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-render-err",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/render-err.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )

    def broken_render(_raw: bytes, _page: int, _dpi: int) -> Image.Image:
        raise RuntimeError("Poppler page rasterizer crashed on page 1")

    proc_render_err = IngestionWorkerProcessor(
        db=render_fail_db,
        storage=FakeStorage(pdf_bytes),
        extractor=GeminiPageExtractor(
            api_key="k",
            client=FakeInteractionsClient({"pdf_kind": "SCANNED", "questions": []}),
        ),
        count_pages_fn=lambda _raw: 2,
        render_page_fn=broken_render,
    )
    res_render_err = proc_render_err.process_next_job()
    assert res_render_err is not None
    assert render_fail_db.failed_calls[0]["retryable"] is True
    assert "Poppler" in render_fail_db.failed_calls[0]["error_message"]

    # Database completion failure + DB fail_job failure -> does NOT raise out of process_next_job()
    class BrokenCompletionDb(FakeDb):
        def complete_job(self, *args: Any, **kwargs: Any) -> Dict[str, Any]:
            raise ConnectionError("Postgres connection dropped during complete_job")

        def fail_job(self, *args: Any, **kwargs: Any) -> Dict[str, Any]:
            raise ConnectionError("Postgres connection still unreachable during fail_job")

    broken_db = BrokenCompletionDb(
        {
            "job": {"id": "job-db-down", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-db-down",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/db-down.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )
    proc_db_down = IngestionWorkerProcessor(
        db=broken_db,
        storage=FakeStorage(pdf_bytes),
        extractor=GeminiPageExtractor(
            api_key="k",
            client=FakeInteractionsClient({"pdf_kind": "SCANNED", "questions": []}),
        ),
        count_pages_fn=lambda _raw: 1,
        render_page_fn=lambda _raw, _page, _dpi: Image.new("RGB", (200, 200), color="white"),
    )
    res_db_down = proc_db_down.process_next_job()
    assert res_db_down is not None
    assert res_db_down["ok"] is False
    assert res_db_down["leaseRecovery"] is True

    # Worker loop survives unexpected exceptions across iterations
    class FlakyProcessor:
        def __init__(self) -> None:
            self.calls = 0

        def process_next_job(self) -> Dict[str, Any] | None:
            self.calls += 1
            if self.calls == 1:
                raise OSError("Unexpected socket failure in claim_next_job")
            return None

    flaky = FlakyProcessor()
    sleeps: List[float] = []
    run_worker_loop(
        processor=flaky,  # type: ignore[arg-type]
        poll_interval_seconds=0.5,
        sleep_fn=sleeps.append,
        max_cycles=2,
    )
    assert flaky.calls == 2
    assert len(sleeps) == 2

    with pytest.raises(KeyboardInterrupt):
        class InterruptingProcessor:
            def process_next_job(self) -> Dict[str, Any] | None:
                raise KeyboardInterrupt()

        run_worker_loop(
            processor=InterruptingProcessor(),  # type: ignore[arg-type]
            poll_interval_seconds=0.1,
            sleep_fn=lambda _s: None,
        )


def test_slow_extraction_renews_lease_and_prevents_other_worker_reclaim() -> None:
    import threading
    import time

    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()

    class CoordinatedLeaseDb:
        def __init__(self) -> None:
            self._lock = threading.Lock()
            self.status = "QUEUED"
            self.worker_id: str | None = None
            self.lease_expires_at = 0.0
            self.heartbeat_count = 0
            self.reclaimed_events = 0
            self.completed_by: str | None = None

        def reclaim_expired_leases(self, backoff_base_seconds: int = 60) -> int:
            with self._lock:
                if self.status == "PROCESSING" and time.monotonic() >= self.lease_expires_at:
                    self.status = "QUEUED"
                    self.worker_id = None
                    self.reclaimed_events += 1
                    return 1
                return 0

        def claim_next_job(self, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any] | None:
            with self._lock:
                if self.status != "QUEUED":
                    return None
                self.status = "PROCESSING"
                self.worker_id = worker_id
                self.lease_expires_at = time.monotonic() + lease_seconds
                return {
                    "job": {"id": "job-slow", "attempt_count": 1},
                    "sourceDocument": {
                        "id": "doc-slow",
                        "storage_bucket": "exam-source-pdfs",
                        "storage_object_path": "aissee/6/2023/slow.pdf",
                        "sha256_checksum": sha,
                        "target_class": 6,
                        "language_code": "en",
                    },
                }

        def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
            with self._lock:
                if self.status == "PROCESSING" and self.worker_id == worker_id:
                    self.lease_expires_at = time.monotonic() + lease_seconds
                    self.heartbeat_count += 1
                    return {"ok": True, "status": "PROCESSING"}
                return {"ok": False, "status": self.status}

        def complete_job(
            self,
            job_id: str,
            worker_id: str,
            page_count: int,
            pdf_kind: str,
            extracted_questions: List[Dict[str, Any]],
            extraction_summary: Dict[str, Any],
        ) -> Dict[str, Any]:
            with self._lock:
                if self.status != "PROCESSING" or self.worker_id != worker_id:
                    raise RuntimeError("Lease lost before complete_job")
                self.status = "EXTRACTED"
                self.completed_by = worker_id
                return {"job": {"id": job_id, "status": "EXTRACTED"}, "insertedCount": len(extracted_questions)}

        def fail_job(self, *args: Any, **kwargs: Any) -> Dict[str, Any]:
            with self._lock:
                self.status = "FAILED"
                return {"job": {"status": "FAILED"}}

    shared_db = CoordinatedLeaseDb()
    worker2_claimed: List[Any] = []

    class SlowExtractor:
        def extract_page(self, **_kwargs: Any) -> Any:
            time.sleep(0.14)
            shared_db.reclaim_expired_leases()
            worker2_claimed.append(shared_db.claim_next_job("worker-2", lease_seconds=1))
            time.sleep(0.14)
            from worker.schemas import PageExtractionResult

            return PageExtractionResult(pdf_kind="SCANNED", questions=[])

    proc = IngestionWorkerProcessor(
        db=shared_db,  # type: ignore[arg-type]
        storage=FakeStorage(pdf_bytes),
        extractor=SlowExtractor(),
        worker_id="worker-1",
        lease_seconds=0.12,  # type: ignore[arg-type]
        heartbeat_interval_seconds=0.03,
        count_pages_fn=lambda _raw: 1,
        render_page_fn=lambda _raw, _page, _dpi: Image.new("RGB", (200, 200), color="white"),
    )

    res = proc.process_next_job()
    assert res is not None
    assert res["job"]["status"] == "EXTRACTED"
    assert shared_db.completed_by == "worker-1"
    assert shared_db.reclaimed_events == 0
    assert shared_db.heartbeat_count >= 3
    assert worker2_claimed == [None]


def test_gemini_response_validation_distinguishes_empty_missing_incomplete_and_invalid_json() -> None:
    import pytest
    from worker.gemini_extractor import (
        GeminiInteractionFailedError,
        GeminiInvalidStructuredOutputError,
        GeminiMissingOutputError,
    )

    # 1. Valid response containing zero questions -> returns empty PageExtractionResult
    valid_empty = FakeInteractionsClient({"pdf_kind": "SCANNED", "questions": []})
    extractor_ok = GeminiPageExtractor(api_key="AIzaFakeSecretKey12345", client=valid_empty)
    empty_res = extractor_ok.extract_page(b"png", 1, "AISSEE", 6, "en")
    assert empty_res.questions == []
    assert empty_res.pdf_kind == "SCANNED"

    # 2. Missing output (output_text=None or blank) -> raises GeminiMissingOutputError
    class MissingOutputClient:
        def __init__(self, output_text: Any, status: str = "completed") -> None:
            self.interactions = self
            self._output_text = output_text
            self._status = status

        def create(self, **_kwargs: Any) -> Any:
            return SimpleNamespace(status=self._status, output_text=self._output_text, errors=None)

    for bad_text in (None, "", "   "):
        ext_missing = GeminiPageExtractor(
            api_key="AIzaFakeSecretKey12345",
            client=MissingOutputClient(bad_text),
        )
        with pytest.raises(GeminiMissingOutputError) as exc_info:
            ext_missing.extract_page(b"png", 1, "AISSEE", 6, "en")
        assert exc_info.value.retryable is True
        assert exc_info.value.error_code == "GEMINI_MISSING_OUTPUT"

    # 3. Incomplete / unsuccessful interaction -> raises GeminiInteractionFailedError without leaking secrets
    class FailedInteractionClient:
        def __init__(self, status: str) -> None:
            self.interactions = self
            self._status = status

        def create(self, **_kwargs: Any) -> Any:
            return SimpleNamespace(
                status=self._status,
                output_text='{"pdf_kind":"UNKNOWN","questions":[]}',
                errors=[SimpleNamespace(code=503, message="Upstream error with token Bearer secret-abc-123 and AIzaSuperSecretKey999")],
            )

    for status in ("incomplete", "failed", "cancelled"):
        ext_failed = GeminiPageExtractor(
            api_key="AIzaFakeSecretKey12345",
            client=FailedInteractionClient(status),
        )
        with pytest.raises(GeminiInteractionFailedError) as exc_info:
            ext_failed.extract_page(b"png", 2, "AISSEE", 6, "en")
        msg = str(exc_info.value)
        assert status in msg
        assert "AIzaSuperSecretKey999" not in msg
        assert "secret-abc-123" not in msg
        assert "[REDACTED]" in msg

    # 4. Invalid structured JSON -> raises GeminiInvalidStructuredOutputError -> retried by processor
    class InvalidJsonClient:
        def __init__(self) -> None:
            self.interactions = self

        def create(self, **_kwargs: Any) -> Any:
            return SimpleNamespace(status="completed", output_text="{not valid json", errors=None)

    ext_bad_json = GeminiPageExtractor(api_key="k", client=InvalidJsonClient())
    with pytest.raises(GeminiInvalidStructuredOutputError):
        ext_bad_json.extract_page(b"png", 1, "AISSEE", 6, "en")

    # End-to-end processor retry path for GeminiMissingOutputError
    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()
    retry_db = FakeDb(
        {
            "job": {"id": "job-gem-missing", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-gem-missing",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/missing.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )
    proc_retry = IngestionWorkerProcessor(
        db=retry_db,
        storage=FakeStorage(pdf_bytes),
        extractor=GeminiPageExtractor(api_key="k", client=MissingOutputClient(None)),
        count_pages_fn=lambda _raw: 1,
        render_page_fn=lambda _raw, _page, _dpi: Image.new("RGB", (200, 200), color="white"),
    )
    res_retry = proc_retry.process_next_job()
    assert res_retry is not None
    assert retry_db.failed_calls[0]["retryable"] is True
    assert retry_db.failed_calls[0]["error_code"] == "GEMINI_MISSING_OUTPUT"


def _active_heartbeat_threads() -> List[str]:
    import threading

    return [t.name for t in threading.enumerate() if t.name.startswith("heartbeat-") and t.is_alive()]


def test_heartbeat_db_failure_aborts_job_stops_next_page_and_never_completes() -> None:
    import threading
    from worker.schemas import PageExtractionResult

    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()
    beat_attempted = threading.Event()
    beat_failed = threading.Event()
    rendered_pages: List[int] = []

    class FailingHeartbeatDb(FakeDb):
        def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
            beat_attempted.set()
            try:
                raise ConnectionError("PostgreSQL socket closed during heartbeat")
            finally:
                beat_failed.set()

    db = FailingHeartbeatDb(
        {
            "job": {"id": "job-hb-err", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-hb-err",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/hb-err.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )

    class CoordinatedExtractor:
        def extract_page(self, **_kwargs: Any) -> PageExtractionResult:
            assert beat_attempted.wait(timeout=2.0)
            assert beat_failed.wait(timeout=2.0)
            return PageExtractionResult(pdf_kind="SCANNED", questions=[])

    def render_page(_raw: bytes, page_num: int, _dpi: int) -> Image.Image:
        rendered_pages.append(page_num)
        return Image.new("RGB", (200, 200), color="white")

    proc = IngestionWorkerProcessor(
        db=db,
        storage=FakeStorage(pdf_bytes),
        extractor=CoordinatedExtractor(),
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.5,
        count_pages_fn=lambda _raw: 2,
        render_page_fn=render_page,
    )
    res = proc.process_next_job()
    assert res is not None
    assert db.completed_calls == []
    assert rendered_pages == [1]
    assert db.failed_calls[0]["retryable"] is True
    assert db.failed_calls[0]["error_code"] == "HEARTBEAT_FAILURE"
    assert _active_heartbeat_threads() == []


def test_heartbeat_timeout_aborts_job_cleanly_without_complete_or_lingering_thread() -> None:
    import threading
    from worker.schemas import PageExtractionResult

    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()
    beat_entered = threading.Event()
    release_stall = threading.Event()

    class StalledHeartbeatDb(FakeDb):
        def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
            beat_entered.set()
            release_stall.wait(timeout=2.0)
            return {"ok": True, "status": "PROCESSING"}

    db = StalledHeartbeatDb(
        {
            "job": {"id": "job-hb-stall", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-hb-stall",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/hb-stall.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )

    late_extractor_finished = False

    class BlockingExtractor:
        def __init__(self, proc_ref: Dict[str, Any]) -> None:
            self._proc_ref = proc_ref

        def extract_page(self, **_kwargs: Any) -> PageExtractionResult:
            nonlocal late_extractor_finished
            assert beat_entered.wait(timeout=2.0)
            proc_obj = self._proc_ref["proc"]
            abort_ev = proc_obj.current_lease_abort_event
            assert abort_ev is not None
            assert abort_ev.wait(timeout=2.0)
            # Release stalled DB call once timeout was deterministically detected so cleanup joins cleanly.
            release_stall.set()
            late_extractor_finished = True
            return PageExtractionResult(pdf_kind="SCANNED", questions=[])

    proc_ref: Dict[str, Any] = {}
    proc = IngestionWorkerProcessor(
        db=db,
        storage=FakeStorage(pdf_bytes),
        extractor=BlockingExtractor(proc_ref),
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.04,
        count_pages_fn=lambda _raw: 2,
        render_page_fn=lambda _raw, _page, _dpi: Image.new("RGB", (200, 200), color="white"),
    )
    proc_ref["proc"] = proc

    try:
        res = proc.process_next_job()
    finally:
        release_stall.set()

    assert late_extractor_finished is True
    assert res is not None
    assert db.completed_calls == []
    assert db.failed_calls[0]["retryable"] is True
    assert db.failed_calls[0]["error_code"] == "HEARTBEAT_TIMEOUT"
    assert _active_heartbeat_threads() == []


def test_heartbeat_calls_never_overlap_for_same_job() -> None:
    import threading
    from worker.schemas import PageExtractionResult

    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()
    state_lock = threading.Lock()
    in_flight = 0
    max_in_flight = 0
    calls_count = 0
    two_beats_seen = threading.Event()
    beat_release = threading.Event()

    class NonOverlapProbeDb(FakeDb):
        def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
            nonlocal in_flight, max_in_flight, calls_count
            with state_lock:
                in_flight += 1
                calls_count += 1
                max_in_flight = max(max_in_flight, in_flight)
                current_call = calls_count
            try:
                if current_call == 1:
                    beat_release.wait(timeout=0.06)
                if current_call >= 2:
                    two_beats_seen.set()
                return {"ok": True, "status": "PROCESSING"}
            finally:
                with state_lock:
                    in_flight -= 1

    db = NonOverlapProbeDb(
        {
            "job": {"id": "job-no-overlap", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-no-overlap",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/no-overlap.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )

    class WaitForBeatsExtractor:
        def extract_page(self, **_kwargs: Any) -> PageExtractionResult:
            # Release the first slow beat only after giving scheduler time to attempt another beat
            beat_release.set()
            assert two_beats_seen.wait(timeout=2.0)
            return PageExtractionResult(pdf_kind="SCANNED", questions=[])

    proc = IngestionWorkerProcessor(
        db=db,
        storage=FakeStorage(pdf_bytes),
        extractor=WaitForBeatsExtractor(),
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.5,
        count_pages_fn=lambda _raw: 1,
        render_page_fn=lambda _raw, _page, _dpi: Image.new("RGB", (200, 200), color="white"),
    )
    res = proc.process_next_job()
    assert res is not None
    assert res["job"]["status"] == "EXTRACTED"
    assert max_in_flight == 1
    assert calls_count >= 2
    assert _active_heartbeat_threads() == []


def test_lease_loss_during_slow_extraction_stops_processing_and_skips_complete_job() -> None:
    import threading
    from worker.schemas import PageExtractionResult

    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()
    extraction_started = threading.Event()
    lease_stolen = threading.Event()
    rendered_pages: List[int] = []

    class StealableDb(FakeDb):
        def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
            if extraction_started.is_set():
                lease_stolen.set()
                return {"ok": False, "status": "PROCESSING"}
            return {"ok": True, "status": "PROCESSING"}

    db = StealableDb(
        {
            "job": {"id": "job-stolen", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-stolen",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/stolen.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )

    class SlowStealExtractor:
        def extract_page(self, **_kwargs: Any) -> PageExtractionResult:
            extraction_started.set()
            assert lease_stolen.wait(timeout=2.0)
            return PageExtractionResult(pdf_kind="SCANNED", questions=[])

    def render_page(_raw: bytes, page_num: int, _dpi: int) -> Image.Image:
        rendered_pages.append(page_num)
        return Image.new("RGB", (200, 200), color="white")

    proc = IngestionWorkerProcessor(
        db=db,
        storage=FakeStorage(pdf_bytes),
        extractor=SlowStealExtractor(),
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.5,
        count_pages_fn=lambda _raw: 2,
        render_page_fn=render_page,
    )
    res = proc.process_next_job()
    assert res is not None
    assert res["cancelled"] is True
    assert res["leaseLost"] is True
    assert rendered_pages == [1]
    assert db.completed_calls == []
    assert db.failed_calls == []
    assert _active_heartbeat_threads() == []


def test_heartbeat_thread_cleanup_on_normal_return_and_exceptions() -> None:
    from worker.schemas import PageExtractionResult

    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()

    # Normal completion
    db_ok = FakeDb(
        {
            "job": {"id": "job-clean-ok", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-clean-ok",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/clean-ok.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )
    proc_ok = IngestionWorkerProcessor(
        db=db_ok,
        storage=FakeStorage(pdf_bytes),
        extractor=GeminiPageExtractor(
            api_key="k",
            client=FakeInteractionsClient({"pdf_kind": "SCANNED", "questions": []}),
        ),
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.5,
        count_pages_fn=lambda _raw: 1,
        render_page_fn=lambda _raw, _page, _dpi: Image.new("RGB", (200, 200), color="white"),
    )
    assert proc_ok.process_next_job() is not None
    assert _active_heartbeat_threads() == []

    # Exception during extraction
    class BoomExtractor:
        def extract_page(self, **_kwargs: Any) -> PageExtractionResult:
            raise RuntimeError("Unexpected extraction failure")

    db_err = FakeDb(
        {
            "job": {"id": "job-clean-err", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-clean-err",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/clean-err.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )
    proc_err = IngestionWorkerProcessor(
        db=db_err,
        storage=FakeStorage(pdf_bytes),
        extractor=BoomExtractor(),
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.5,
        count_pages_fn=lambda _raw: 1,
        render_page_fn=lambda _raw, _page, _dpi: Image.new("RGB", (200, 200), color="white"),
    )
    assert proc_err.process_next_job() is not None
    assert db_err.completed_calls == []
    assert len(db_err.failed_calls) == 1
    assert _active_heartbeat_threads() == []


def test_postgres_repository_configures_connect_and_statement_timeouts(monkeypatch: Any) -> None:
    import sys

    connect_calls: List[Dict[str, Any]] = []
    executed: List[Any] = []

    class FakeCursor:
        def __enter__(self) -> "FakeCursor":
            return self

        def __exit__(self, *_args: Any) -> None:
            return None

        def execute(self, sql: str, params: Any = None) -> None:
            executed.append((sql, params))

        def fetchone(self) -> Any:
            return ({"ok": True, "status": "PROCESSING"},)

    class FakeConn:
        def __enter__(self) -> "FakeConn":
            return self

        def __exit__(self, *_args: Any) -> None:
            return None

        def cursor(self) -> FakeCursor:
            return FakeCursor()

    def fake_connect(dsn: str, **kwargs: Any) -> FakeConn:
        connect_calls.append({"dsn": dsn, **kwargs})
        return FakeConn()

    fake_psycopg2 = SimpleNamespace(connect=fake_connect)
    monkeypatch.setitem(sys.modules, "psycopg2", fake_psycopg2)

    from worker.db import PostgresIngestionRepository

    repo = PostgresIngestionRepository(
        database_url="postgresql://localhost/test",
        connect_timeout_seconds=7,
        heartbeat_timeout_seconds=4.5,
        statement_timeout_ms=15000,
    )
    hb = repo.heartbeat_job("11111111-1111-1111-1111-111111111111", "worker-1", lease_seconds=300)
    assert hb == {"ok": True, "status": "PROCESSING"}
    assert connect_calls[0]["connect_timeout"] == 7
    assert any(
        "set_config('lock_timeout'" in sql and params == ("4500ms", "4500ms")
        for sql, params in executed
    )


def test_stalled_final_heartbeat_in_verify_keeps_scheduler_stopped_and_joins_cleanly() -> None:
    import threading
    from worker.processor import _JobLeaseSession

    scheduler_alive_during_final_beat: List[bool] = []
    first_beat_done = threading.Event()
    final_beat_entered = threading.Event()
    release_final_beat = threading.Event()
    call_counter = 0

    class FinalStallDb(FakeDb):
        def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
            nonlocal call_counter
            call_counter += 1
            if call_counter == 1:
                first_beat_done.set()
            if call_counter >= 2:
                scheduler_alive_during_final_beat.append(
                    any(
                        t.name.startswith("heartbeat-sched-") and t.is_alive()
                        for t in threading.enumerate()
                    )
                )
                final_beat_entered.set()
                release_final_beat.wait(timeout=2.0)
            return {"ok": True, "status": "PROCESSING"}

    # Subcase A: Final beat stalls past heartbeat_timeout, then finishes within cleanup budget
    db_a = FinalStallDb(None)
    session_a = _JobLeaseSession(
        db=db_a,
        job_id="job-final-a",
        worker_id="worker-1",
        lease_seconds=300,
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.03,
    )
    session_a.start()
    try:
        # Wait deterministically until at least 1 periodic beat ran, then verify_and_stop enters final beat
        def _release_on_abort() -> None:
            assert final_beat_entered.wait(timeout=2.0)
            assert session_a.abort_event.wait(timeout=2.0)
            release_final_beat.set()

        releaser = threading.Thread(target=_release_on_abort, daemon=True)
        releaser.start()
        assert first_beat_done.wait(timeout=2.0)

        ok = session_a.verify_and_stop_before_complete()
        releaser.join(timeout=2.0)
    finally:
        release_final_beat.set()
        session_a.close()

    assert ok is False
    assert session_a.aborted is True
    assert session_a.reason == "heartbeat_timeout"
    assert session_a.cleanup_timed_out is False
    assert scheduler_alive_during_final_beat == [False]
    assert _active_heartbeat_threads() == []

    # Subsequent calls after close must not spawn new threads
    assert session_a._invoke_heartbeat_once() is False
    assert _active_heartbeat_threads() == []

    # Subcase B: Final beat remains blocked past cleanup budget -> verify_and_stop marks cleanup_timed_out immediately
    call_counter = 0
    final_beat_entered.clear()
    release_final_beat.clear()
    db_b = FinalStallDb(None)
    session_b = _JobLeaseSession(
        db=db_b,
        job_id="job-final-b",
        worker_id="worker-1",
        lease_seconds=300,
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.03,
    )
    # Keep scheduler stopped cleanly and trigger verify_and_stop directly while final beat stays blocked
    call_counter = 1
    try:
        ok_b = session_b.verify_and_stop_before_complete()
        # Right when verify_and_stop_before_complete returns (even before outer close()), cleanup_timed_out MUST be recorded
        assert ok_b is False
        assert session_b.aborted is True
        assert session_b.cleanup_timed_out is True
    finally:
        release_final_beat.set()
        session_b.close()

    assert _active_heartbeat_threads() == []

    # End-to-end processor integration: stalled final beat prevents complete_job and records HEARTBEAT_TIMEOUT
    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()
    e2e_first_beat = threading.Event()
    e2e_beat_entered = threading.Event()
    e2e_release = threading.Event()

    class EndToEndFinalStallDb(FakeDb):
        def __init__(self, payload: Dict[str, Any]) -> None:
            super().__init__(payload)
            self.beats = 0

        def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
            self.beats += 1
            if self.beats == 1:
                e2e_first_beat.set()
            if self.beats >= 2:
                e2e_beat_entered.set()
                e2e_release.wait(timeout=2.0)
            return {"ok": True, "status": "PROCESSING"}

    e2e_db = EndToEndFinalStallDb(
        {
            "job": {"id": "job-final-e2e", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-final-e2e",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/final-e2e.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )

    class WaitPeriodicBeatExtractor:
        def extract_page(self, **_kwargs: Any) -> Any:
            from worker.schemas import PageExtractionResult

            assert e2e_first_beat.wait(timeout=2.0)
            return PageExtractionResult(pdf_kind="SCANNED", questions=[])

    proc = IngestionWorkerProcessor(
        db=e2e_db,
        storage=FakeStorage(pdf_bytes),
        extractor=WaitPeriodicBeatExtractor(),
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.03,
        count_pages_fn=lambda _raw: 1,
        render_page_fn=lambda _raw, _page, _dpi: Image.new("RGB", (200, 200), color="white"),
    )

    def _release_e2e_on_abort() -> None:
        assert e2e_beat_entered.wait(timeout=2.0)
        abort_ev = proc.current_lease_abort_event
        assert abort_ev is not None
        assert abort_ev.wait(timeout=2.0)
        e2e_release.set()

    t_e2e = threading.Thread(target=_release_e2e_on_abort, daemon=True)
    t_e2e.start()
    try:
        res_e2e = proc.process_next_job()
        t_e2e.join(timeout=2.0)
    finally:
        e2e_release.set()

    assert res_e2e is not None
    assert e2e_db.completed_calls == []
    assert e2e_db.failed_calls[0]["error_code"] == "HEARTBEAT_TIMEOUT"
    assert _active_heartbeat_threads() == []


def test_worker_propagates_mixed_pdf_document_validation_scan_metrics_and_preserves_blocking_drafts() -> None:
    from worker.schemas import PageExtractionResult, ExtractedQuestionPayload

    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()

    db = FakeDb(
        {
            "job": {"id": "job-doc-val", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-doc-val",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2024/mixed.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
                "supportedTaxonomy": [
                    {"subjectSlug": "mathematics", "subjectName": "Mathematics", "sectionName": "Mathematics"}
                ],
            },
        }
    )

    class MixedTwoPageExtractor:
        def extract_page(self, **kwargs: Any) -> PageExtractionResult:
            page_num = int(kwargs["page_number"])
            if page_num == 1:
                return PageExtractionResult(
                    pdf_kind="DIGITAL",
                    questions=[
                        ExtractedQuestionPayload(
                            question_number=1,
                            question_text=r"Broken latex $\frac{1}{2$",
                            options={"A": "1", "B": "2", "C": "3", "D": "4"},
                            suggested_correct_option="A",
                            suggested_subject_slug="Mathematics",
                            suggested_section_label="Mathematics",
                            confidence_score=0.96,
                        )
                    ],
                )
            return PageExtractionResult(
                pdf_kind="SCANNED",
                questions=[
                    ExtractedQuestionPayload(
                        question_number=3,
                        question_text="Q3 after gap in Mathematics",
                        options={"A": "10", "B": "20", "C": "30", "D": "40"},
                        suggested_correct_option="B",
                        suggested_subject_slug="unknown-branch",
                        suggested_section_label="Mathematics",
                        spans_page_boundary=True,
                        confidence_score=0.91,
                    )
                ],
            )

    def render_page(_raw: bytes, page_num: int, _dpi: int) -> Image.Image:
        if page_num == 1:
            return Image.new("RGB", (1600, 2200), color="white")
        # Low-resolution blank scanned page on page 2
        return Image.new("RGB", (500, 600), color="white")

    proc = IngestionWorkerProcessor(
        db=db,
        storage=FakeStorage(pdf_bytes),
        extractor=MixedTwoPageExtractor(),
        heartbeat_interval_seconds=0.5,
        heartbeat_timeout_seconds=0.5,
        count_pages_fn=lambda _raw: 2,
        render_page_fn=render_page,
    )
    res = proc.process_next_job()
    assert res is not None
    assert res["job"]["status"] == "EXTRACTED"
    assert len(db.completed_calls) == 1
    completed = db.completed_calls[0]
    assert completed["pdf_kind"] == "MIXED"
    summary = completed["extraction_summary"]
    assert summary["blockingErrorCount"] >= 1
    assert summary["warningCount"] >= 1
    assert summary["pdfKindBreakdown"]["pageCounts"]["DIGITAL"] == 1
    assert summary["pdfKindBreakdown"]["pageCounts"]["SCANNED"] == 1
    assert len(completed["extracted_questions"]) == 2
    q1, q3 = completed["extracted_questions"]
    assert "INVALID_LATEX" in q1["extractionFlags"]
    assert any(e["severity"] == "error" for e in q1["validationErrors"])
    assert "LOW_SCAN_RESOLUTION" in q3["extractionFlags"]
    assert "QUESTION_NUMBER_GAP" in q3["extractionFlags"]
    assert "PAGE_BOUNDARY_CONTINUATION" in q3["extractionFlags"]
    assert "UNKNOWN_TAXONOMY_TAG" in q3["extractionFlags"]
    assert q3["rawExtraction"]["advisoryTaxonomy"]["rawSubjectSlug"] == "unknown-branch"


def test_heartbeat_state_machine_abort_before_during_render_boundary_and_shutdown() -> None:
    import threading
    from worker.processor import _JobLeaseSession
    from worker.schemas import PageExtractionResult

    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()

    # 1. Abort before page 1 renders (requested inside storage download)
    rendered_before: List[int] = []
    db_before = FakeDb(
        {
            "job": {"id": "job-abort-before", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-abort-before",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/before.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )

    class AbortOnDownloadStorage(FakeStorage):
        def __init__(self, raw: bytes, proc_holder: Dict[str, Any]) -> None:
            super().__init__(raw)
            self._proc_holder = proc_holder

        def download_private_object(self, bucket: str, object_path: str) -> bytes:
            self._proc_holder["proc"].request_abort("cancelled", "Cancelled before rendering")
            return super().download_private_object(bucket, object_path)

    holder_before: Dict[str, Any] = {}
    proc_before = IngestionWorkerProcessor(
        db=db_before,
        storage=AbortOnDownloadStorage(pdf_bytes, holder_before),
        extractor=GeminiPageExtractor(
            api_key="k",
            client=FakeInteractionsClient({"pdf_kind": "DIGITAL", "questions": []}),
        ),
        count_pages_fn=lambda _raw: 2,
        render_page_fn=lambda _r, p, _d: (rendered_before.append(p) or Image.new("RGB", (200, 200))),
    )
    holder_before["proc"] = proc_before
    res_before = proc_before.process_next_job()
    assert res_before is not None
    assert res_before.get("cancelled") is True
    assert rendered_before == []
    assert db_before.completed_calls == []

    # 2. Abort during page 1 rendering stops before Gemini extraction and page 2
    rendered_during: List[int] = []
    db_during = FakeDb(
        {
            "job": {"id": "job-abort-render", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-abort-render",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/render.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )
    extractor_called = False

    class NeverExtract:
        def extract_page(self, **_kwargs: Any) -> PageExtractionResult:
            nonlocal extractor_called
            extractor_called = True
            return PageExtractionResult(pdf_kind="DIGITAL", questions=[])

    holder_during: Dict[str, Any] = {}

    def abort_during_render(_r: bytes, p: int, _d: int) -> Image.Image:
        rendered_during.append(p)
        holder_during["proc"].request_abort("cancelled", "Cancelled during render")
        return Image.new("RGB", (200, 200))

    proc_during = IngestionWorkerProcessor(
        db=db_during,
        storage=FakeStorage(pdf_bytes),
        extractor=NeverExtract(),
        count_pages_fn=lambda _raw: 2,
        render_page_fn=abort_during_render,
    )
    holder_during["proc"] = proc_during
    res_during = proc_during.process_next_job()
    assert res_during is not None
    assert rendered_during == [1]
    assert extractor_called is False
    assert db_during.completed_calls == []

    # 3. Abort at page boundary (after page 1 extraction finishes, before page 2 renders)
    rendered_boundary: List[int] = []
    db_boundary = FakeDb(
        {
            "job": {"id": "job-abort-boundary", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-abort-boundary",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/boundary.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )
    holder_boundary: Dict[str, Any] = {}

    class AbortAtEndOfPage1Extractor:
        def extract_page(self, **kwargs: Any) -> PageExtractionResult:
            holder_boundary["proc"].request_abort("cancelled", "Cancelled at page boundary")
            return PageExtractionResult(pdf_kind="DIGITAL", questions=[])

    proc_boundary = IngestionWorkerProcessor(
        db=db_boundary,
        storage=FakeStorage(pdf_bytes),
        extractor=AbortAtEndOfPage1Extractor(),
        count_pages_fn=lambda _raw: 2,
        render_page_fn=lambda _r, p, _d: (rendered_boundary.append(p) or Image.new("RGB", (200, 200))),
    )
    holder_boundary["proc"] = proc_boundary
    res_boundary = proc_boundary.process_next_job()
    assert res_boundary is not None
    assert rendered_boundary == [1]
    assert db_boundary.completed_calls == []

    # 4. State machine unit test: abort during active heartbeat & shutdown while beat in flight
    beat_in_flight = threading.Event()
    release_beat = threading.Event()

    class ControlledBeatDb(FakeDb):
        def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
            beat_in_flight.set()
            release_beat.wait(timeout=2.0)
            return {"ok": True, "status": "PROCESSING"}

    sm_db = ControlledBeatDb({"job": {"id": "job-sm", "attempt_count": 1}, "sourceDocument": {}})
    session = _JobLeaseSession(
        db=sm_db,
        job_id="job-sm",
        worker_id="worker-sm",
        lease_seconds=60,
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.5,
    )
    session.start()
    try:
        assert beat_in_flight.wait(timeout=2.0)
        session.request_abort("cancelled", "Abort during in-flight heartbeat")
        release_beat.set()
        assert session.ensure_healthy_at_boundary() is False
        assert session.verify_and_stop_before_complete() is False
    finally:
        release_beat.set()
        session.close()
    assert _active_heartbeat_threads() == []


def test_abort_and_lease_loss_precedence_over_processing_exceptions() -> None:
    import threading
    from worker.gemini_extractor import GeminiMissingOutputError
    from worker.schemas import PageExtractionResult
    from worker.validators import InvalidPdfArtifactError

    pdf_bytes = b"%PDF-1.7\n%%EOF"
    sha = hashlib.sha256(pdf_bytes).hexdigest()

    # 1. Abort during rendering followed by a secondary rendering exception -> cancellation wins over RENDER_ERROR
    render_holder: Dict[str, Any] = {}
    db_render_abort = FakeDb(
        {
            "job": {"id": "job-render-abort-exc", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-render-abort-exc",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/render-abort.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )

    def abort_then_throw_render(_raw: bytes, _page: int, _dpi: int) -> Image.Image:
        render_holder["proc"].request_abort("cancelled", "Cancelled before secondary render error")
        raise RuntimeError("Poppler interrupted after cancel")

    proc_render_abort = IngestionWorkerProcessor(
        db=db_render_abort,
        storage=FakeStorage(pdf_bytes),
        extractor=GeminiPageExtractor(
            api_key="k",
            client=FakeInteractionsClient({"pdf_kind": "DIGITAL", "questions": []}),
        ),
        count_pages_fn=lambda _raw: 2,
        render_page_fn=abort_then_throw_render,
    )
    render_holder["proc"] = proc_render_abort
    res_render_abort = proc_render_abort.process_next_job()
    assert res_render_abort is not None
    assert res_render_abort.get("cancelled") is True
    assert res_render_abort.get("reason") == "cancelled"
    assert db_render_abort.failed_calls == []
    assert db_render_abort.completed_calls == []

    # 2. Lease loss during extraction followed by an extraction exception -> leaseLost wins over GEMINI error
    extract_started = threading.Event()
    beat_finished_or_in_flight = threading.Event()

    class StealAndRaceDb(FakeDb):
        def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
            if extract_started.is_set():
                beat_finished_or_in_flight.set()
                return {"ok": False, "status": "PROCESSING"}
            return {"ok": True, "status": "PROCESSING"}

    db_lease_exc = StealAndRaceDb(
        {
            "job": {"id": "job-lease-exc", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-lease-exc",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/lease-exc.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )

    class FailAfterStealExtractor:
        def extract_page(self, **_kwargs: Any) -> PageExtractionResult:
            extract_started.set()
            assert beat_finished_or_in_flight.wait(timeout=2.0)
            raise GeminiMissingOutputError("Stream aborted mid-response")

    proc_lease_exc = IngestionWorkerProcessor(
        db=db_lease_exc,
        storage=FakeStorage(pdf_bytes),
        extractor=FailAfterStealExtractor(),
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.5,
        count_pages_fn=lambda _raw: 1,
        render_page_fn=lambda _r, _p, _d: Image.new("RGB", (200, 200), color="white"),
    )
    res_lease_exc = proc_lease_exc.process_next_job()
    assert res_lease_exc is not None
    assert res_lease_exc.get("cancelled") is True
    assert res_lease_exc.get("leaseLost") is True
    assert db_lease_exc.failed_calls == []
    assert db_lease_exc.completed_calls == []

    # 3. Heartbeat failure overlapping with PDF page-count/download failure -> HEARTBEAT_FAILURE wins over INVALID_PDF
    inspect_entered = threading.Event()
    hb_failing = threading.Event()

    class FailingHbOverPdfDb(FakeDb):
        def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
            if inspect_entered.is_set():
                hb_failing.set()
                raise ConnectionError("Heartbeat DB link lost")
            return {"ok": True, "status": "PROCESSING"}

    db_hb_overlap = FailingHbOverPdfDb(
        {
            "job": {"id": "job-hb-pdf-overlap", "attempt_count": 1},
            "sourceDocument": {
                "id": "doc-hb-pdf-overlap",
                "storage_bucket": "exam-source-pdfs",
                "storage_object_path": "aissee/6/2023/hb-pdf.pdf",
                "sha256_checksum": sha,
                "target_class": 6,
                "language_code": "en",
            },
        }
    )

    def inspect_then_invalid_pdf(_raw: bytes) -> int:
        inspect_entered.set()
        assert hb_failing.wait(timeout=2.0)
        raise InvalidPdfArtifactError("Truncated read due to aborted job")

    proc_hb_overlap = IngestionWorkerProcessor(
        db=db_hb_overlap,
        storage=FakeStorage(pdf_bytes),
        extractor=GeminiPageExtractor(
            api_key="k",
            client=FakeInteractionsClient({"pdf_kind": "DIGITAL", "questions": []}),
        ),
        heartbeat_interval_seconds=0.01,
        heartbeat_timeout_seconds=0.5,
        count_pages_fn=inspect_then_invalid_pdf,
        render_page_fn=lambda _r, _p, _d: Image.new("RGB", (200, 200), color="white"),
    )
    res_hb_overlap = proc_hb_overlap.process_next_job()
    assert res_hb_overlap is not None
    assert len(db_hb_overlap.failed_calls) == 1
    assert db_hb_overlap.failed_calls[0]["error_code"] == "HEARTBEAT_FAILURE"
    assert db_hb_overlap.completed_calls == []
    assert _active_heartbeat_threads() == []
