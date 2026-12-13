from __future__ import annotations

import json
from typing import Any, Dict, List, Optional


class PostgresIngestionRepository:
    def __init__(
        self,
        database_url: str,
        connect_timeout_seconds: int = 10,
        heartbeat_timeout_seconds: float = 10.0,
        statement_timeout_ms: int = 30000,
    ) -> None:
        self._database_url = database_url
        self._connect_timeout_seconds = max(1, int(connect_timeout_seconds))
        self._heartbeat_timeout_ms = max(100, int(float(heartbeat_timeout_seconds) * 1000))
        self._statement_timeout_ms = max(100, int(statement_timeout_ms))

    def _connect(self):
        import psycopg2

        return psycopg2.connect(
            self._database_url,
            connect_timeout=self._connect_timeout_seconds,
            keepalives=1,
            keepalives_idle=10,
            keepalives_interval=5,
            keepalives_count=3,
        )

    def _apply_local_timeouts(self, cur: Any, timeout_ms: int) -> None:
        timeout_str = f"{max(100, int(timeout_ms))}ms"
        cur.execute(
            "SELECT set_config('lock_timeout', %s, true), set_config('statement_timeout', %s, true);",
            (timeout_str, timeout_str),
        )

    def reclaim_expired_leases(self, backoff_base_seconds: int = 60) -> int:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute("SET LOCAL ROLE service_role;")
                self._apply_local_timeouts(cur, self._statement_timeout_ms)
                cur.execute(
                    "SELECT public.ingestion_reclaim_expired_leases_tx(%s);",
                    (backoff_base_seconds,),
                )
                row = cur.fetchone()
                return int(row[0]) if row else 0

    def claim_next_job(self, worker_id: str, lease_seconds: int = 300) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute("SET LOCAL ROLE service_role;")
                self._apply_local_timeouts(cur, self._statement_timeout_ms)
                cur.execute(
                    "SELECT public.ingestion_claim_next_job_tx(%s, %s);",
                    (worker_id, lease_seconds),
                )
                row = cur.fetchone()
                return row[0] if row and row[0] is not None else None

    def heartbeat_job(self, job_id: str, worker_id: str, lease_seconds: int = 300) -> Dict[str, Any]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute("SET LOCAL ROLE service_role;")
                self._apply_local_timeouts(cur, self._heartbeat_timeout_ms)
                cur.execute(
                    "SELECT public.ingestion_heartbeat_job_tx(%s::uuid, %s, %s);",
                    (job_id, worker_id, lease_seconds),
                )
                row = cur.fetchone()
                return row[0] if row and row[0] is not None else {"ok": False}

    def complete_job(
        self,
        job_id: str,
        worker_id: str,
        page_count: int,
        pdf_kind: str,
        extracted_questions: List[Dict[str, Any]],
        extraction_summary: Dict[str, Any],
    ) -> Dict[str, Any]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute("SET LOCAL ROLE service_role;")
                self._apply_local_timeouts(cur, self._statement_timeout_ms)
                cur.execute(
                    "SELECT public.ingestion_complete_job_tx(%s::uuid, %s, %s, %s, %s::jsonb, %s::jsonb);",
                    (
                        job_id,
                        worker_id,
                        page_count,
                        pdf_kind,
                        json.dumps(extracted_questions),
                        json.dumps(extraction_summary),
                    ),
                )
                row = cur.fetchone()
                return row[0]

    def fail_job(
        self,
        job_id: str,
        worker_id: str,
        error_code: str,
        error_message: str,
        retryable: bool = True,
        backoff_seconds: int = 60,
    ) -> Dict[str, Any]:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute("SET LOCAL ROLE service_role;")
                self._apply_local_timeouts(cur, self._statement_timeout_ms)
                cur.execute(
                    "SELECT public.ingestion_fail_job_tx(%s::uuid, %s, %s, %s, %s, %s);",
                    (job_id, worker_id, error_code, error_message, retryable, backoff_seconds),
                )
                row = cur.fetchone()
                return row[0]
