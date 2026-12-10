# ADR-004: Attempt Lifecycle, Server Timing and Response Synchronization

**Status:** Proposed  
**Date:** 2026-12-10

---

## Context

Currently, `hooks/useCBT.ts` manages the countdown timer and full attempt payload in `localStorage`, and `components/exam/TestExamClient.tsx` submits client-derived timestamps to `POST /api/submit-test` without idempotency keys or multi-tab protection. This allows clock tampering, duplicate submissions, and silent overwrites across tabs.

## Decision

1. **Server-Authoritative Lifecycle (`CREATED -> IN_PROGRESS -> SUBMITTED -> EVALUATED`):** `POST /api/attempts` creates an attempt with `status = 'IN_PROGRESS'` and authoritative `expires_at = started_at + duration_minutes` (**zero grace period**). The browser timer is display-only.
2. **Expiry as an Auto-Submit Event (`submission_reason = TIME_EXPIRED`):** Using the server's authoritative UTC clock, when `now >= expires_at` (including at the exact `expires_at` boundary), a background expiry processor or late request triggers automatic submission (`IN_PROGRESS -> SUBMITTED`) recording `submission_reason = TIME_EXPIRED` using the **last successfully synchronized responses**, even when the student's browser is closed. Only manual submissions arriving strictly when `now < expires_at` record `submission_reason = USER_SUBMITTED`.
3. **Concurrency-Safe & Idempotent Submission/Expiry:** Both manual submission (`POST /api/attempts/[id]/submit`) and background expiry processing acquire a row lock (`SELECT ... FOR UPDATE`) and perform an atomic conditional transition (`WHERE status = 'IN_PROGRESS'`). Idempotency keys are scoped uniquely per `(attempt_id, submit_idempotency_key)` (for submit) and `(attempt_id, sync_idempotency_key)` (for sync batches) alongside a canonical `request_hash`:
   - **Same key + same `request_hash`:** Safe retry returns the stored evaluated result (`200 OK`) without creating a second evaluation.
   - **Same key + different `request_hash`:** Rejected (`422` / `409` `IdempotencyKeyConflictError`) rather than silently mutating state.
   - **Concurrent manual submit vs. expiry sweep:** Only one transitions `IN_PROGRESS -> SUBMITTED`; the other observes `SUBMITTED`/`EVALUATED` and returns the single evaluation.
4. **Single Active Session Lock:** Each attempt issues an `active_session_token` to prevent silent multi-tab conflicts (`409 Conflict` on stale tab sync).
5. **Debounced Incremental Sync:** The client persists unsynced edits locally in `localStorage` as a recovery buffer and syncs changed responses via `PATCH /api/attempts/[id]/sync` on a short debounce + periodic 10–15s heartbeat with version numbers and idempotency keys. UI marks responses saved only after server acknowledgement.

*(Physical sync storage granularity—upserting `attempt_responses` rows live vs. updating `responses_snapshot` JSONB and normalizing on submit—remains open under `OD-DB-02`.)*

## Alternatives Considered

1. **Separate `EXPIRED` Attempt State Before/Instead of `SUBMITTED`:** Rejected because expiry is an event that produces a submission (`submission_reason = TIME_EXPIRED`), not a distinct non-submitted outcome.
2. **Sync Entire Attempt JSON on Every Click:** Rejected due to excessive write amplification, payload size, and race conditions during burst load.

## Consequences

- **Positive:** Tamper-resistant exam timing, zero loss of acknowledged answers, safe handling of concurrent expiry/manual submit races, clean recovery across refreshes/network drops.
- **Negative:** Requires sync status indicator in CBT UI ("Saving..." / "Saved" / "Offline - queued") and multi-tab takeover UX.

## Risks

- Burst write pressure on PostgreSQL if 5,000+ students sync simultaneously every 10s (mitigated via changed-only diffs and load testing in Phases 5 and 9).

## Revisit Conditions

- Revisit sync cadence (10–15s) and storage format (`OD-DB-02`) after Phase 5 burst load tests.
