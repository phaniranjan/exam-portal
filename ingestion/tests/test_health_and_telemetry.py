from __future__ import annotations

import json
import urllib.error
import urllib.request

from worker.health import WorkerHealthTracker, resolve_health_port, start_health_server


def test_worker_health_tracker_transitions_and_omits_sensitive_operational_fields() -> None:
    tracker = WorkerHealthTracker(worker_id="py-worker-test", max_consecutive_failures=2)
    assert tracker.is_ready() is False

    tracker.record_cycle_idle()
    snap = tracker.snapshot()
    assert snap["status"] == "ok"
    assert snap["ready"] is True
    assert snap["cyclesCompleted"] == 1
    assert snap["consecutiveFailures"] == 0
    assert snap["hasError"] is False

    tracker.record_job_processed("job-secret-123")
    snap2 = tracker.snapshot()
    assert snap2["jobsProcessed"] == 1
    assert "lastJobId" not in snap2
    assert "lastErrorDiagnostic" not in snap2

    # First error keeps ready=True, second consecutive error degrades ready -> False
    tracker.record_cycle_error("postgres://postgres:supersecret@db.host:5432/postgres Bearer eyJaaa.bbb.ccc")
    assert tracker.is_ready() is True
    tracker.record_cycle_error("timeout connecting with SUPABASE_SERVICE_ROLE_KEY=secretval")
    assert tracker.is_ready() is False

    degraded = tracker.snapshot()
    assert degraded["hasError"] is True
    assert "lastErrorDiagnostic" not in degraded
    assert "lastJobId" not in degraded
    assert "supersecret" not in tracker.last_error_diagnostic
    assert "secretval" not in tracker.last_error_diagnostic
    assert "eyJaaa.bbb.ccc" not in tracker.last_error_diagnostic


def test_resolve_health_port_prefers_cloud_run_port_env_then_worker_port() -> None:
    assert resolve_health_port({}) == 8081
    assert resolve_health_port({"INGESTION_HEALTH_PORT": "9090"}) == 9090
    assert resolve_health_port({"PORT": "8080", "INGESTION_HEALTH_PORT": "9090"}) == 8080


def test_health_http_server_serves_minimal_health_and_ready_without_job_or_error_leaks() -> None:
    tracker = WorkerHealthTracker(worker_id="py-worker-http", max_consecutive_failures=1)
    server = start_health_server(tracker, host="127.0.0.1", port=0)
    port = server.server_address[1]
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2) as res:
            assert res.status == 200
            body = json.loads(res.read().decode("utf-8"))
            assert body["service"] == "exam-portal-ingestion-worker"
            assert "lastJobId" not in body
            assert "lastErrorDiagnostic" not in body

        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/ready", timeout=2)
            raise AssertionError("Expected 503 when worker has not completed first cycle")
        except urllib.error.HTTPError as err:
            assert err.code == 503

        tracker.record_cycle_idle()
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/ready", timeout=2) as ready_res:
            assert ready_res.status == 200
            ready_body = json.loads(ready_res.read().decode("utf-8"))
            assert ready_body["ready"] is True
    finally:
        server.shutdown()
        server.server_close()
