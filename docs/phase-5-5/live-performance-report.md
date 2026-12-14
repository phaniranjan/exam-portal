# Phase 5.5 — Live Staging Performance Validation Report

**Orchestration & Safety Gates:** `CI_VALIDATED` ([`load-tests/lib/liveRunner.ts`](../../load-tests/lib/liveRunner.ts), [`scripts/run-live-load.mjs`](../../scripts/run-live-load.mjs), [`.github/workflows/load-test-manual.yml`](../../.github/workflows/load-test-manual.yml))  
**Live Cloud Load Execution (`10`, `100`, `500` VUs):** **`BLOCKED`** / **`NOT_MEASURED`**

> **Strict Rule Enforced:** Local Vitest route simulation (`tests/integration/loadHarnessSimulation.test.ts`) and loopback TCP harness tests (`tests/load/liveStagingRunner.test.ts`) validate code correctness only and are **not** cloud capacity or latency evidence.

---

## 1. Required Cloud Scenarios Status

| Scenario | VUs | Objective | Documented SLO Gate (from `docs/TEST_STRATEGY.md` / `load-tests/`) | Cloud Execution Status | Observed Evidence |
| :--- | ---: | :--- | :--- | :---: | :--- |
| **Baseline** | `10` | Verify end-to-end cloud CBT flow, TLS, auth, DB pool | `0` lost acked answers, `0` duplicate evals, `5xx = 0` | **`BLOCKED`** | No staging endpoint or `STAGING_LOAD_DB_URL` provisioned (`OD-TEST-02`). |
| **Intermediate (`OD-TEST-01`)** | `100` | Validate expected initial load across CBT & Practice | `p95` dashboard `< 500 ms`, `p95` submit `< 800 ms`, `0` response loss | **`NOT_MEASURED`** | Blocked behind 10-VU baseline & staging provisioning (`OD-TEST-01`). |
| **Target (`OD-TEST-02`)** | `500` | Validate MVP concurrency & expiry/submission burst | `0` lost acked responses, `0` duplicate evals, DB pool & CPU safe | **`NOT_MEASURED`** | Blocked strictly behind passing 100-VU live staging run (`OD-TEST-02`). |
| **Recovery** | TBD | Verify post-load recovery & `REQUIRES_DB_RESET` cleanup | Restored `/api/ready = 200` and clean synthetic teardown | **`NOT_MEASURED`** | Blocked until live staging run executes. |

---

## 2. Measurement Record Template (Required Per Executed Run)

| Field | Current Phase 5.5 Status |
| :--- | :--- |
| Environment / Provider / Revision | `NOT_PROVISIONED` / `NOT_DEPLOYED` |
| Git Commit SHA & Test Date | `NOT_EXECUTED` |
| Throughput, `p50` / `p95` / `p99`, HTTP status distribution | **`NOT_MEASURED`** |
| Supabase DB CPU, Supavisor connection utilization, query latency | **`NOT_MEASURED`** |
| Cloud Run CPU, memory, cold starts & autoscaling replicas | **`NOT_MEASURED`** |
| Ingestion worker health & queue behavior under load | **`NOT_MEASURED`** |
| Verdict | **`BLOCKED`** |
