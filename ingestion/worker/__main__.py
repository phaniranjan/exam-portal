from __future__ import annotations

import logging
import time

from worker.config import WorkerSettings
from worker.db import PostgresIngestionRepository
from worker.gemini_extractor import GeminiPageExtractor
from worker.processor import IngestionWorkerProcessor
from worker.storage import PrivateSupabaseStorageClient

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("exam-portal-ingestion")


def main() -> None:
    settings = WorkerSettings.from_env()
    processor = IngestionWorkerProcessor(
        db=PostgresIngestionRepository(settings.database_url),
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
        pdf_dpi=settings.pdf_dpi,
    )
    logger.info("Starting ingestion worker %s with model %s", settings.worker_id, settings.gemini_model)
    while True:
        result = processor.process_next_job()
        if result is None:
            time.sleep(settings.poll_interval_seconds)
        else:
            logger.info("Processed job cycle: %s", result)


if __name__ == "__main__":
    main()
