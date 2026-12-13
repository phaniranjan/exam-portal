from __future__ import annotations

import logging
import time
from typing import Callable

from worker.config import WorkerSettings
from worker.gemini_extractor import GeminiPageExtractor, sanitize_error_diagnostic
from worker.processor import IngestionWorkerProcessor

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("exam-portal-ingestion")


def run_worker_loop(
    processor: IngestionWorkerProcessor,
    poll_interval_seconds: float,
    sleep_fn: Callable[[float], None] = time.sleep,
    max_cycles: int | None = None,
) -> None:
    cycles = 0
    while max_cycles is None or cycles < max_cycles:
        cycles += 1
        try:
            result = processor.process_next_job()
            if result is None:
                sleep_fn(poll_interval_seconds)
            else:
                logger.info("Processed job cycle: %s", result)
        except (KeyboardInterrupt, SystemExit):
            raise
        except Exception as exc:
            logger.exception(
                "Unhandled exception in ingestion worker cycle; continuing loop: %s",
                sanitize_error_diagnostic(str(exc)),
            )
            sleep_fn(poll_interval_seconds)


def main() -> None:
    from worker.db import PostgresIngestionRepository
    from worker.storage import PrivateSupabaseStorageClient

    settings = WorkerSettings.from_env()
    processor = IngestionWorkerProcessor(
        db=PostgresIngestionRepository(
            settings.database_url,
            connect_timeout_seconds=settings.db_connect_timeout_seconds,
            heartbeat_timeout_seconds=settings.heartbeat_timeout_seconds,
            statement_timeout_ms=settings.db_statement_timeout_ms,
        ),
        storage=PrivateSupabaseStorageClient(
            settings.supabase_url, settings.supabase_service_role_key
        ),
        extractor=GeminiPageExtractor(
            api_key=settings.gemini_api_key,
            model=settings.gemini_model,
        ),
        worker_id=settings.worker_id,
        artifacts_bucket=settings.artifacts_bucket,
        lease_seconds=settings.lease_seconds,
        backoff_base_seconds=settings.backoff_base_seconds,
        max_pdf_pages=settings.max_pdf_pages,
        heartbeat_interval_seconds=settings.heartbeat_interval_seconds,
        heartbeat_timeout_seconds=settings.heartbeat_timeout_seconds,
        pdf_dpi=settings.pdf_dpi,
    )
    logger.info(
        "Starting ingestion worker %s with model %s (max_pages=%s)",
        settings.worker_id,
        settings.gemini_model,
        settings.max_pdf_pages,
    )
    run_worker_loop(processor, poll_interval_seconds=settings.poll_interval_seconds)


if __name__ == "__main__":
    main()
