from __future__ import annotations

import json
import urllib.error
import urllib.request

from worker.health import WorkerHealthTracker, start_health_server


def test_worker_health_tracker_transitions_and_sanitizes_errors() -> None:
    tracker = WorkerHealthTracker(worker_id="py-worker-test", max_consecutive_failures=2)
    assert tracker.is_ready() is False

    tracker.record_cycle_idle()
    snap = tracker.snapshot()
    assert snap["status"] == "ok"
    assert snap["ready"] is True
    assert snap["cyclesCompleted"] == 1
    assert snap["consecutiveFailures"] == 0

    tracker.record_job_processed("job-123")
    snap2 = tracker.snapshot()
    assert snap2["jobsProcessed"] == 1
    assert snap2["lastJobId"] == "job-123"

    # First error keeps ready=True, second consecutive error degrades ready -> False
    tracker.record_cycle_error("postgres://postgres:supersecret@db.host:5432/postgres Bearer eyJaaa.bbb.ccc")
    assert tracker.is_ready() is True
    tracker.record_cycle_error("timeout connecting with SUPABASE_SERVICE_ROLE_KEY=secretval")
    assert tracker.is_ready() is False

    degraded = tracker.snapshot()
    assert "supersecret" not in degraded["lastErrorDiagnostic"]
    assert "secretval" not in degraded["lastErrorDiagnostic"]
    assert "eyJaaa.bbb.ccc" not in degraded["lastErrorDiagnostic"]


def test_health_http_server_serves_health_and_ready_without_secrets() -> None:
    tracker = WorkerHealthTracker(worker_id="py-worker-http", max_consecutive_failures=1)
    server = start_health_server(tracker, host="127.0.0.1", port=0)
    port = server.server_address[1]
    try:
        # Initially not ready (503) before first loop cycle, while /health returns 200
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2) as res:
            assert res.status == 200
            body = json.loads(res.read().decode("utf-8"))
            assert body["workerId"] == "py-worker-http"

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
