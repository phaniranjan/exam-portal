# ADR-008: Cloud Provider and Hosting Strategy

**Status:** Open  
**Date:** 2026-12-10

---

## Context

The project currently targets Supabase (PostgreSQL, Auth, Storage) for initial MVP integration while requiring a cloud-agnostic architecture capable of scaling from 500 concurrent students to 5,000+ concurrent sessions and 100,000 registered users without vendor lock-in or surprise egress/connection costs.

## Decision

**Keep Architecture Cloud-Agnostic (Final Provider Selection Open):**
- Use standard PostgreSQL SQL migrations (`supabase/migrations/`), Next.js standard container/App Router runtime, and infrastructure repository/storage/queue interfaces so hosting providers can be swapped without domain rewrites.
- Retain Supabase PostgreSQL as the initial database candidate for Phases 1–4.
- Evaluate hosting (`Vercel` vs. `Cloud Run` / `ECS` / `Fly.io`), managed PostgreSQL + connection pooler, S3-compatible Object Storage, CDN/WAF, queue, and operational cost prior to Phase 5 production deployment (`OD-ARCH-01`).

## Alternatives Considered

1. **Lock Early to AWS-Only or Vercel+Supabase-Only APIs:** Rejected to avoid tight coupling to proprietary runtime primitives (e.g., vendor-specific queues or Edge-only storage SDKs inside domain services).
2. **Self-Hosted Kubernetes Cluster at MVP:** Rejected due to unnecessary operational complexity for a 500-concurrent-user MVP.

## Consequences

- **Positive:** Predictable cost/capacity evaluation before committing to production infrastructure; clean separation of vendor SDKs inside `src/infrastructure/`.
- **Negative:** Requires thin adapter wrappers around storage signed URLs and job queues rather than calling vendor SDKs inline.

## Risks

- Serverless Next.js cold starts or per-invocation DB connection spikes during 500-user exam submission bursts if connection pooling is misconfigured.

## Revisit Conditions

- Must be decided before Phase 5 (Infrastructure & Pilot Load Validation).
