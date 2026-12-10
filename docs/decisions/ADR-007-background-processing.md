# ADR-007: Asynchronous Background Processing and Job Queue

**Status:** Open  
**Date:** 2026-12-10

---

## Context

The platform requires reliable asynchronous execution for two distinct workloads:
1. **Heavy AI/PDF/Media Jobs:** Long-running PDF ingestion (`Phase 4`) and future OMR/handwriting evaluation (`Phase 8`).
2. **Time-Critical Expiry & Re-evaluation Jobs:** Automatically submitting overdue `IN_PROGRESS` attempts when a student's `expires_at` passes (`submission_reason = TIME_EXPIRED`, using the last synchronized responses, idempotently and safely under concurrent requests even if the browser is closed in `Phase 2`), and bulk evaluation revisions (`attempt_evaluations`).

## Decision

**Core Pattern Agreed (Implementation Choice Open):** Isolate background workloads from Next.js request handlers using a durable job queue and retry-safe, idempotent workers with dead-letter handling.

*Open Choice (`OD-ARCH-02`):*
- **Option A (Initial MVP Simplicity):** PostgreSQL-backed queue (`pgmq` or `SKIP LOCKED` job table in Supabase) + scheduled sweep for `TIME_EXPIRED` auto-submissions, running inside isolated Python/worker processes.
- **Option B (Managed Queue / Redis):** Cloud Tasks / AWS SQS / Redis BullMQ for high-throughput delayed jobs and dead-letter queues.

## Alternatives Considered

1. **In-Process `setTimeout` or `Promise` Inside Next.js:** Rejected because serverless/stateless instances recycle and drop in-memory timers.
2. **Synchronous API Execution:** Rejected due to HTTP timeouts and poor UX.

## Consequences

- **Positive:** Prevents timeouts, enables retries with exponential backoff, isolates AI/image memory from student traffic.
- **Negative:** Introduces worker deployment and queue-lag monitoring requirements.

## Risks

- Option A (`SKIP LOCKED` polling) can add DB polling overhead if tuned poorly; Option B adds extra infrastructure before cloud provider selection (`ADR-008`).

## Revisit Conditions

- Must be resolved prior to Phase 2 (deadline expiry auto-submission worker) and Phase 4 (PDF ingestion queue).
