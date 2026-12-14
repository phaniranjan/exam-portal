from __future__ import annotations

from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
from typing import Any

from worker.gemini_extractor import sanitize_error_diagnostic


class WorkerHealthTracker:
    """Thread-safe non-secret runtime health tracker for the Python ingestion worker."""

    def __init__(
        self,
        worker_id: str,
        max_consecutive_failures: int = 3,
        commit_sha: str | None = None,
    ) -> None:
        self._lock = threading.Lock()
        self._worker_id = worker_id
        self._max_consecutive_failures = max(1, max_consecutive_failures)
        self._commit_sha = commit_sha
        self._started_at = datetime.now(timezone.utc).isoformat()
        self._cycles_completed = 0
        self._jobs_processed = 0
        self._consecutive_failures = 0
        self._last_cycle_at: str | None = None
        self._last_job_id: str | None = None
        self._last_error_diagnostic: str | None = None

    def record_cycle_idle(self) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._lock:
            self._cycles_completed += 1
            self._consecutive_failures = 0
            self._last_cycle_at = now_iso

    def record_job_processed(self, job_id: str) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._lock:
            self._cycles_completed += 1
            self._jobs_processed += 1
            self._consecutive_failures = 0
            self._last_cycle_at = now_iso
            self._last_job_id = str(job_id)

    def record_cycle_error(self, message: str) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        safe_diag = sanitize_error_diagnostic(message or "Unknown worker error")[:240]
        with self._lock:
            self._cycles_completed += 1
            self._consecutive_failures += 1
            self._last_cycle_at = now_iso
            self._last_error_diagnostic = safe_diag

    def is_ready(self) -> bool:
        with self._lock:
            return (
                self._cycles_completed > 0
                and self._consecutive_failures < self._max_consecutive_failures
            )

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            ready = (
                self._cycles_completed > 0
                and self._consecutive_failures < self._max_consecutive_failures
            )
            return {
                "status": "ok",
                "ready": ready,
                "service": "exam-portal-ingestion-worker",
                "workerId": self._worker_id,
                "commitSha": self._commit_sha,
                "startedAt": self._started_at,
                "lastCycleAt": self._last_cycle_at,
                "cyclesCompleted": self._cycles_completed,
                "jobsProcessed": self._jobs_processed,
                "consecutiveFailures": self._consecutive_failures,
                "lastJobId": self._last_job_id,
                "lastErrorDiagnostic": self._last_error_diagnostic,
            }


def start_health_server(
    tracker: WorkerHealthTracker,
    host: str = "0.0.0.0",
    port: int = 8081,
) -> ThreadingHTTPServer:
    """Starts a daemon HTTP server exposing secret-free /health and /ready probes."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            payload = tracker.snapshot()
            if path == "/health":
                status = 200
            elif path == "/ready":
                status = 200 if payload["ready"] else 503
            else:
                self.send_response(404)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                return

            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True, name="ingestion-health-http")
    thread.start()
    return server
