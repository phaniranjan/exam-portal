# ADR-004: Attempt Lifecycle, Server Timing and Response Synchronization

**Status:** Proposed  
**Date:** 2026-12-10

---

## Context

Currently, `hooks/useCBT.ts` manages the countdown timer and full attempt payload in `localStorage`, and `TestExamClient.tsx` submits client-derived timestamps to `POST /api/submit-test` without idempotency keys or multi-tab protection. This allows clock tampering, duplicate submissions, and silent overwrites across tabs.

## Decision

1. **Server-Authoritative Lifecycle & Deadline:** `POST /api/attempts` creates an attempt with `status = 'IN_PROGRESS'` and authoritative `expires_at = started_at + duration_minutes` (zero grace period). The browser timer is display-only.
2. **Background Expiry:** A server/worker job finalizes overdue `IN_PROGRESS` attempts at `expires_at`, scoring the last synchronized responses even if the student closed the browser.
3. **Single Active Session Lock:** Each attempt issues an `active_session_token` to prevent silent multi-tab conflicts (`409 Conflict` on stale tab sync).
4. **Debounced Incremental Sync:** The client persists unsynced edits locally in `localStorage` as a recovery buffer and syncs changed responses via `PATCH /api/attempts/[id]/sync` on a short debounce and periodic 10–15s heartbeat with version numbers and idempotency keys. UI marks responses saved only after server acknowledgement.
5. **Idempotent Submission:** `POST /api/attempts/[id]/submit` locks the attempt row (`FOR UPDATE`) and accepts an idempotency key so retries return the existing evaluated result safely.

*(Physical sync storage granularity—upserting `attempt_responses` rows live vs. updating `responses_snapshot` JSONB and fanning out on submit—remains open under `OD-DB-02`.)*

## Alternatives Considered

1. **Sync Entire Attempt JSON on Every Click:** Rejected due to excessive write amplification, payload size, and race conditions during burst load.
2. **Client-Side Timer with Post-Submit Validation Only:** Rejected because students closing their browser would never receive an auto-evaluated result.

## Consequences

- **Positive:** Tamper-resistant exam timing, zero loss of acknowledged answers, clean recovery across refreshes/network drops.
- **Negative:** Requires sync status indicator in CBT UI ("Saving..." / "Saved" / "Offline - queued") and multi-tab takeover UX.

## Risks

- Burst write pressure on PostgreSQL if 5,000+ students sync simultaneously every 10s (mitigated via changed-only diffs and load testing in Phase 5).

## Revisit Conditions

- Revisit sync cadence (10–15s) and storage format (`OD-DB-02`) after Phase 5 burst load tests.
