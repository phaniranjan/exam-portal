# ADR-003: Authentication, Authorization and Answer-Key Isolation

**Status:** Proposed *(Technical Auth Model Resolved via `OD-SEC-01`; Statutory DPDP Legal Review Tracked in `OD-PRD-01`)*  
**Date:** 2026-12-11

---

## Context

In the Phase 1 baseline (`supabase/migrations/001_initial_schema.sql` through `004_stage_b_privilege_lockdown.sql`, `lib/examService.ts`), answer-key isolation, Stage B column-level `SELECT` restrictions, and authenticated `POST /api/attempts*` execution are established. Before opening student onboarding in Phase 2, we must decide how children aged 10–14 register and sign in without requiring personal email ownership, while upholding child privacy, verifiable parental consent, account recovery, and future support for school-managed accounts.

## Decision

1. **Mandatory Student Auth Before Production:** Require authenticated sessions for persisted exams; remove permissive `user_id IS NULL` RLS policies.
2. **API-First Boundary:** Browser communicates exclusively with Next.js API Route Handlers / Server Components—never directly with privileged Supabase tables.
3. **User-Scoped JWT vs. Privileged `service_role` Separation:**
   - **User-Scoped JWT Client:** Used for student-owned reads (`auth.uid() = user_id`), where PostgreSQL RLS enforces ownership.
   - **Privileged `service_role` Server Client (`lib/supabaseServer.ts`):** Restricted strictly to server-side scoring against `question_answer_keys`, evaluation revision writes, background `TIME_EXPIRED` auto-submission, and admin/ingestion operations. **Because Supabase `service_role` bypasses all RLS policies, every privileged operation using `service_role` must first perform explicit application-level authentication, role (`RBAC`), and resource-ownership checks.** Never expose `service_role` credentials to browser/client bundles.
4. **Answer-Key Isolation:** Move `correct_option` and `explanation` into `question_answer_keys` with zero public/student RLS policies.
5. **RBAC + RLS Defense-in-Depth:** Enforce explicit role checks (`student`, `guardian`, `content_manager`, `reviewer`, `admin`) in Next.js handlers backed by PostgreSQL RLS.
6. **Student Onboarding & Sign-In Model (`OD-SEC-01` Resolved — Guardian-Managed Onboarding + Student Username & PIN):**
   - **Guardian Registration & Account Control:** Parents/guardians register using a verified email address (supported initially by Supabase Auth). One verified guardian may create, consent to, link, and manage **multiple** child student accounts (`1 -> N`), handle account recovery, reset student PINs, withdraw consent, deactivate accounts, and trigger erasure requests.
   - **Student Credentials (`Username + PIN`):** Personal email ownership is **not** required for students aged 10–14. Students sign in with a unique system-validated `username` and secret `PIN` via a dedicated server-side credential and session service (`POST /api/auth/student/login`).
   - **Provider-Independent Identity & Authorization:** Core domain identity (`accounts` / `profiles`, `user_roles`, `guardian_student_links`, `consent_records`, `auth_sessions`) is modeled in PostgreSQL independently of the external auth provider (`auth_provider` + nullable `external_subject_id`), enabling school-managed accounts and institutional SSO in later phases without re-architecting attempts or scoring.
   - **Separated Session Lifecycles:**
     1. *Guardian Auth Session:* Used exclusively for guardian account management, consent, recovery, and child management—**never** shared or reused to take a student's exam attempt.
     2. *Student Auth Session:* Short-lived, securely managed, revocable server-side session (`HTTP-only` secure cookie on Web; short-lived token in Keystore/Keychain on future Mobile) carrying strict server-side authorization (`student` role, active account, valid consent). Revoking consent, deactivating the student, or resetting a PIN immediately invalidates active student auth sessions (`401`).
     3. *Examination Attempt Session (`active_session_token`, `ADR-004`):* Remains strictly isolated to single-tab/device attempt write-locking (`409 Conflict`) and never allows auth-session revocation or PIN resets to silently alter server UTC deadlines (`now >= expires_at`) or `TIME_EXPIRED` auto-submission.
   - **Credential Security & Anti-Brute-Force Hygiene:** Student PINs must **never** be stored in plaintext or logged anywhere; store only memory-hard salted hashes (`Argon2id` or `scrypt`), validate with constant-time comparison, and enforce multi-layer rate limiting (`429`), exponential backoff, and temporary account lockout requiring cooldown or guardian PIN reset.

*(Statutory legal sign-off on the Indian DPDP verifiable-parental-consent artifact remains tracked under `OD-PRD-01` prior to Phase 6 public launch.)*

## Alternatives Considered

1. **Require Personal Email / Magic Link for 10–14-Year-Old Students:** Rejected because many minor students in India do not have personal email accounts or dedicated smartphones, increasing guardian friction or encouraging shared inbox credentials.
2. **Share a Single Guardian Session for Student Exam Attempts:** Rejected because mixing parent and child sessions blurs audit trails, prevents multi-child separation on shared home devices, and violates least-privilege boundaries.
3. **Continue Client-Side Supabase Queries with Column-Level Views:** Rejected because direct client DB access makes rate-limiting, single-session locking, and idempotent submission orchestration harder to enforce consistently.
4. **Anonymous Session Tokens Only:** Rejected for production because children lose history across devices and guardian consent/data-deletion rights require stable identity records.

## Consequences

- **Positive:** Eliminates pre-submission answer-key leakage, prevents guest attempt tampering, enables durable cross-device history and audit logging.
- **Negative:** Requires login/onboarding UX appropriate for 10–14-year-olds and legal review of parental consent before public launch.

## Risks

- Privilege bypass if a developer calls a `service_role` helper without running application-layer auth/RBAC/ownership checks first (mitigated via mandatory guard wrappers and exhaustive authorization tests).
- Accidental leakage if a developer imports `lib/supabaseServer.ts` in a client component (mitigated via `server-only` guard and bundle checks).

## Revisit Conditions

- Upon legal review of child privacy requirements (`OD-PRD-01`) or decision on keeping a stateless unpersisted guest demo on `/`.
