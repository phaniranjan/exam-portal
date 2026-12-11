# Exam Portal

A scalable, distraction-free Computer-Based Testing (CBT) and assessment platform for **AISSEE** (Sainik School) and **JNVST** (Navodaya) entrance examinations (Class 6 & Class 9), designed as an API-first modular monolith with asynchronous Python ingestion workers.

## Current Baseline (Phase 1 Complete)

- **CBT Interface (`/test/[paperId]`):** Timed exam runner with KaTeX mathematical rendering (`MathText`), linked reading passages, question palette state tracking, mark for review, clear response, server-synchronized answer deltas, and `localStorage` recovery buffering.
- **Pure Domain Logic (`src/domain/`):** Framework-independent TypeScript modules for assessment scoring (`src/domain/assessment/`) and attempt lifecycle state transitions (`src/domain/attempts/`).
- **Server-Authoritative APIs (`app/api/`):** Authenticated lifecycle endpoints (`POST /api/attempts`, `PATCH /api/attempts/[attemptId]/sync`, `POST /api/attempts/[attemptId]/submit`) backed by transactional PostgreSQL RPCs and public-safe question DTO projection (`PUBLIC_QUESTION_COLUMNS`).
- **Database Security (`supabase/migrations/001`–`004`):** Answer-key isolation (`question_answer_keys`), immutable evaluation revision history (`attempt_evaluations`, `attempt_evaluation_items`), lock-safe expiry handling (`now >= expires_at`, zero grace period), and Stage B column-level `questions` / `user_attempts` privilege lockdown.
- **CI Quality Gates (`.github/workflows/ci.yml`):** Automated typecheck, ESLint, Vitest suite, production build, bundle secret/answer-key verification, and PostgreSQL 16 migration/RLS/lock-race integration checks.

## Local Development & Quality Gates

Run commands from the WSL bash environment:

```bash
npm install
npm run dev
```

Verify changes against all quality gates:

```bash
npm run typecheck
npm run lint
npm run test:run
npm run build
npm run verify:bundle
```

## Architecture & Design Documentation

- [Product Requirements](docs/PRODUCT_REQUIREMENTS.md)
- [Architecture Specification](docs/ARCHITECTURE.md)
- [Database Design Specification](docs/DATABASE_DESIGN.md)
- [Security & Child Privacy Specification](docs/SECURITY.md)
- [Implementation Roadmap](docs/IMPLEMENTATION_ROADMAP.md)
- [Test Strategy & QA](docs/TEST_STRATEGY.md)
- [Content Ingestion Design](docs/CONTENT_INGESTION_DESIGN.md)
- [Architecture Decision Records (`docs/decisions/`)](docs/decisions)
