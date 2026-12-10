# ADR-001: Modular Monolith with Asynchronous Workers

**Status:** Accepted  
**Date:** 2026-12-10

---

## Context

Exam Portal must evolve from an early Next.js MVP into a multi-examination platform supporting AISSEE, JNVST, an admin review portal, and AI-assisted PDF ingestion, scaling from an initial **500 concurrent students** toward **100,000 registered students** and **5,000+ concurrent sessions** without slowing down delivery for a small engineering team.

## Decision

Adopt a **Scalable Modular Monolith** inside a single deployable Next.js application organized by business domains (`examination`, `question-bank`, `assessment`, `attempts`, `results`, `identity`, `content-management`) with strict layer separation (Presentation → Application → Domain ← Infrastructure), paired with **separate asynchronous Python workers** for PDF/AI/OMR workloads and background deadline-expiry auto-submission.

## Alternatives Considered

1. **Microservices from Day 1:** Separate services for Exams, Attempts, Scoring, Results, Users, and Admin. Rejected due to distributed transaction complexity, operational overhead, network latency during exam bursts, and slower refactoring at MVP stage.
2. **Pure Monolith (Everything Inside Next.js Request Handlers):** Run PDF rasterization and Gemini calls inside Next.js API routes. Rejected because long-running PDF/image tasks hit serverless/request timeouts and compete for memory/CPU with live exam sessions.

## Consequences

- **Positive:** Single web deployment, strong TypeScript type safety across domains, atomic database transactions for scoring, clear module boundaries allowing future service extraction if load demands it.
- **Negative:** Requires discipline (linting/review) to prevent Presentation components from bypassing Application/Domain layers and importing Infrastructure directly.

## Risks

- Accidental tight coupling across domains if repository boundaries are bypassed.
- Shared database connection pool contention between live CBT traffic and background workers if pooling/limits are not isolated.

## Revisit Conditions

- A specific domain (e.g., high-concurrency response ingestion or analytics) hits independent scaling limits that cannot be solved via stateless horizontal Next.js scaling, caching, and read replicas.
