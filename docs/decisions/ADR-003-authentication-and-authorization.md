# ADR-003: Authentication, Authorization and Answer-Key Isolation

**Status:** Proposed  
**Date:** 2026-12-10

---

## Context

In the current baseline (`supabase/migrations/001_initial_schema.sql`, `lib/examService.ts`), `questions` stores `correct_option` and `explanation` on a publicly readable table, `user_attempts` allows `SELECT`/`UPDATE` wherever `user_id IS NULL`, and students take tests anonymously. Because users are children aged 10–14, production requires authentication, RBAC, answer-key protection, and child privacy compliance.

## Decision

1. **Mandatory Student Auth Before Production:** Require authenticated sessions for persisted exams; remove permissive `user_id IS NULL` RLS policies.
2. **API-First Boundary:** Browser communicates exclusively with Next.js API Route Handlers / Server Components—never directly with privileged Supabase tables.
3. **User-Scoped JWT vs. Privileged `service_role` Separation:**
   - **User-Scoped JWT Client:** Used for student-owned reads (`auth.uid() = user_id`), where PostgreSQL RLS enforces ownership.
   - **Privileged `service_role` Server Client (`lib/supabaseServer.ts`):** Restricted strictly to server-side scoring against `question_answer_keys`, evaluation revision writes, background `TIME_EXPIRED` auto-submission, and admin/ingestion operations. **Because Supabase `service_role` bypasses all RLS policies, every privileged operation using `service_role` must first perform explicit application-level authentication, role (`RBAC`), and resource-ownership checks.** Never expose `service_role` credentials to browser/client bundles.
4. **Answer-Key Isolation:** Move `correct_option` and `explanation` into `question_answer_keys` with zero public/student RLS policies.
5. **RBAC + RLS Defense-in-Depth:** Enforce explicit role checks (`student`, `content_manager`, `reviewer`, `admin`, future `guardian`) in Next.js handlers backed by PostgreSQL RLS.

*(Exact student login UX and DPDP verifiable parental consent workflow remain open under `OD-PRD-01` and `OD-SEC-01`.)*

## Alternatives Considered

1. **Continue Client-Side Supabase Queries with Column-Level Views:** Rejected because direct client DB access makes rate-limiting, single-session locking, and idempotent submission orchestration harder to enforce consistently.
2. **Anonymous Session Tokens Only:** Rejected for production because children lose history across devices and guardian consent/data-deletion rights require stable identity records.

## Consequences

- **Positive:** Eliminates pre-submission answer-key leakage, prevents guest attempt tampering, enables durable cross-device history and audit logging.
- **Negative:** Requires login/onboarding UX appropriate for 10–14-year-olds and legal review of parental consent before public launch.

## Risks

- Privilege bypass if a developer calls a `service_role` helper without running application-layer auth/RBAC/ownership checks first (mitigated via mandatory guard wrappers and exhaustive authorization tests).
- Accidental leakage if a developer imports `lib/supabaseServer.ts` in a client component (mitigated via `server-only` guard and bundle checks).

## Revisit Conditions

- Upon legal review of child privacy requirements (`OD-PRD-01`) or decision on keeping a stateless unpersisted guest demo on `/`.
