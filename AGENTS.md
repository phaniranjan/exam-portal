# AGENTS.md - Exam Portal

## Overview
A scalable, distraction-free examination portal for **AISSEE** (Sainik School) and **JNVST** (Navodaya) entrance exams (Class 6 & 9), built as a modular monolith with asynchronous Python workers.
- **Frontend:** Next.js App Router (`next@16.4.2`, React 19), TypeScript, Tailwind CSS v4, Lucide Icons, KaTeX (math notation).
- **Backend / DB:** PostgreSQL via Supabase (`@supabase/supabase-js` initial candidate), Next.js Route Handlers.
- **Ingestion (Planned):** Python 3 workers (`pdf2image`, `psycopg2-binary`, `google-genai`).

## Directory Layout
- `/app`: App Router pages (`/`, `/test/[paperId]`; planned `/dashboard`, `/results/[attemptId]`, `/admin/*`) and API routes (`/api/submit-test`).
- `/components/exam`: `QuestionCard`, `QuestionPalette`, `TimerHeader`, `SubmitModal`, `MathText`, `TestExamClient`.
- `/hooks`: Client CBT state hooks (`useCBT.ts`).
- `/lib`: Supabase client, data access (`examService.ts`), mock fixtures (`mockData.ts`), utilities.
- `/src`: Target modular domain/application/infrastructure layers (migrated incrementally).
- `/types`: TypeScript interfaces (`database.ts`).
- `/supabase`: SQL migrations (`migrations/`) and seed scripts (`seed.sql`).
- `/ingestion`: Planned Python PDF/Gemini extraction workers.
- `/docs`: Product requirements, architecture, database design, security, roadmap, test strategy, ingestion design, and ADRs (`docs/decisions/`).

## Mandatory Engineering Rules for AI Agents
1. **Read Design Docs First:** Before implementing any feature or fix, review `docs/PRODUCT_REQUIREMENTS.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE_DESIGN.md`, `docs/SECURITY.md`, `docs/IMPLEMENTATION_ROADMAP.md`, `docs/TEST_STRATEGY.md`, `docs/CONTENT_INGESTION_DESIGN.md`, and relevant ADRs under `docs/decisions/`.
2. **Respect Architecture Boundaries & Multi-Client Readiness:** Keep Presentation (`app/`, `components/`, `hooks/`), Application, Domain, and Infrastructure layers cleanly separated. Domain and Application layers must remain independent of React, Next.js, browser APIs, and client UI so future Android/iOS clients can share the same API-first backend (`ADR-010`). Never put business logic or privileged database access inside client components, and do not introduce mobile dependencies, mobile monorepos, or separate mobile backends during Web MVP phases.
3. **API-First DTOs & Contracts:** Keep API request/response DTOs separate from database models, align shared question/response/extraction payloads with JSON Schema / OpenAPI contracts, and never assume Next.js UI components are reusable in native mobile apps.
4. **TDD with Risk-Based Coverage:** Follow TDD for domain logic (write failing tests first). Require exhaustive tests for critical business rules (scoring, deadlines, response sync, authorization, idempotent submission/expiry) and keep domain logic pure and independently testable.
5. **Incremental Changes & Compatibility:** Do not perform unnecessary rewrites. Preserve existing working functionality and backward compatibility through small, focused, reviewable PRs.
6. **Never Expose Answer Keys Early:** `correct_option`, answer-key payloads, and scoring metadata must never be sent to client components or public APIs before an attempt is submitted/evaluated.
7. **Guard `service_role` Access:** Supabase `service_role` bypasses RLS and must never reach browser code or mobile clients. Every privileged server operation using `service_role` must first verify caller authentication, role (`RBAC`), and ownership at the application layer.
8. **Server-Authoritative Timing, Expiry & Evaluation History:** Never trust client clocks, client-calculated timestamps, push notifications, or client-side scoring. Use server-authoritative `started_at` / `expires_at` deadlines (zero grace period: `now >= expires_at` triggers `TIME_EXPIRED` auto-submission of last synced responses), concurrency-safe idempotent submission, and immutable evaluation revision history (`attempt_evaluations` + per-question `attempt_evaluation_items`).
9. **Human-Verified Content Only:** AI extraction confidence scores are advisory signals only; never auto-publish AI output or bypass independent answer-key verification and four-eyes approval.
10. **Resilient CBT State:** Maintain local client storage (`localStorage` on Web) strictly as an offline/refresh recovery buffer alongside server-acknowledged response synchronization.
11. **Student Safety & UX (Ages 10–14):** Zero ads and zero behavioral tracking anywhere on the portal (Web or future mobile), especially during active exam sessions. Keep the UI clean, accessible, and responsive.
12. **Keep ADRs Current:** Update or add an ADR in `docs/decisions/` whenever an architectural or schema decision changes, without marking unresolved choices as Accepted.
13. **Run Quality Gates Before Completion:** Always execute `npx tsc --noEmit`, `npm run lint`, unit/integration tests (once configured in Phase 1), and `npm run build` before marking work complete.
14. **Terminal Environment:** Always use the WSL / bash terminal to execute commands. Do not use Windows PowerShell or CMD.
