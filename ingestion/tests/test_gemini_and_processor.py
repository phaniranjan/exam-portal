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
        render_pages_fn=lambda _raw, _dpi: [Image.new("RGB", (800, 800), color="white")],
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
        render_pages_fn=lambda _raw, _dpi: [Image.new("RGB", (400, 400), color="white")],
    )
    res_retry = transient_proc.process_next_job()
    assert res_retry is not None
    assert transient_db.failed_calls[0]["retryable"] is True
    assert transient_db.failed_calls[0]["backoff_seconds"] == 120
