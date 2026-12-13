from __future__ import annotations

import os
from dataclasses import dataclass

DEPRECATED_MODEL_PREFIXES = ("gemini-2.5", "gemini-2.0", "gemini-1.5")
DEFAULT_GEMINI_MODEL = "gemini-3.8-flash"
MAX_PDF_PAGES = 300


@dataclass(frozen=True)
class WorkerSettings:
    database_url: str
    supabase_url: str
    supabase_service_role_key: str
    gemini_api_key: str
    gemini_model: str = DEFAULT_GEMINI_MODEL
    source_pdf_bucket: str = "exam-source-pdfs"
    artifacts_bucket: str = "exam-ingestion-artifacts"
    worker_id: str = "py-ingestion-worker-1"
    lease_seconds: int = 300
    heartbeat_interval_seconds: float | None = None
    heartbeat_timeout_seconds: float = 10.0
    db_connect_timeout_seconds: int = 10
    db_statement_timeout_ms: int = 30000
    poll_interval_seconds: float = 5.0
    backoff_base_seconds: int = 60
    max_pdf_bytes: int = 50 * 1024 * 1024
    max_pdf_pages: int = MAX_PDF_PAGES
    pdf_dpi: int = 200

    @classmethod
    def from_env(cls) -> "WorkerSettings":
        database_url = (
            os.environ.get("INGESTION_DATABASE_URL")
            or os.environ.get("SUPABASE_DB_URL")
            or os.environ.get("DATABASE_URL")
            or ""
        ).strip()
        supabase_url = (
            os.environ.get("SUPABASE_URL")
            or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
            or ""
        ).strip()
        service_role_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
        gemini_api_key = os.environ.get("GEMINI_API_KEY", "").strip()
        gemini_model = os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL

        if any(gemini_model.startswith(prefix) for prefix in DEPRECATED_MODEL_PREFIXES):
            raise ValueError(
                f"Deprecated Gemini model '{gemini_model}' is disallowed; use '{DEFAULT_GEMINI_MODEL}'."
            )

        if not database_url or not supabase_url or not service_role_key or not gemini_api_key:
            raise RuntimeError(
                "Missing required ingestion worker environment variables "
                "(DATABASE_URL/SUPABASE_DB_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, GEMINI_API_KEY)."
            )

        max_pdf_pages = int(os.environ.get("INGESTION_MAX_PDF_PAGES", str(MAX_PDF_PAGES)))
        if max_pdf_pages < 1 or max_pdf_pages > MAX_PDF_PAGES:
            raise ValueError(
                f"INGESTION_MAX_PDF_PAGES ({max_pdf_pages}) must be between 1 and {MAX_PDF_PAGES}."
            )

        lease_seconds = int(os.environ.get("INGESTION_LEASE_SECONDS", "300"))
        raw_hb_interval = os.environ.get("INGESTION_HEARTBEAT_INTERVAL_SECONDS", "").strip()
        heartbeat_interval_seconds = float(raw_hb_interval) if raw_hb_interval else None
        heartbeat_timeout_seconds = float(os.environ.get("INGESTION_HEARTBEAT_TIMEOUT_SECONDS", "10.0"))
        if heartbeat_timeout_seconds <= 0 or heartbeat_timeout_seconds >= lease_seconds:
            raise ValueError(
                f"INGESTION_HEARTBEAT_TIMEOUT_SECONDS ({heartbeat_timeout_seconds}) must be > 0 and < lease_seconds ({lease_seconds})."
            )
        db_connect_timeout_seconds = int(os.environ.get("INGESTION_DB_CONNECT_TIMEOUT_SECONDS", "10"))
        db_statement_timeout_ms = int(os.environ.get("INGESTION_DB_STATEMENT_TIMEOUT_MS", "30000"))

        return cls(
            database_url=database_url,
            supabase_url=supabase_url.rstrip("/"),
            supabase_service_role_key=service_role_key,
            gemini_api_key=gemini_api_key,
            gemini_model=gemini_model,
            worker_id=os.environ.get("INGESTION_WORKER_ID", "py-ingestion-worker-1").strip(),
            lease_seconds=lease_seconds,
            heartbeat_interval_seconds=heartbeat_interval_seconds,
            heartbeat_timeout_seconds=heartbeat_timeout_seconds,
            db_connect_timeout_seconds=max(1, db_connect_timeout_seconds),
            db_statement_timeout_ms=max(100, db_statement_timeout_ms),
            poll_interval_seconds=float(os.environ.get("INGESTION_POLL_INTERVAL_SECONDS", "5.0")),
            backoff_base_seconds=int(os.environ.get("INGESTION_BACKOFF_BASE_SECONDS", "60")),
            max_pdf_pages=max_pdf_pages,
            pdf_dpi=int(os.environ.get("INGESTION_PDF_DPI", "200")),
        )
