# Security & Child Privacy Specification — Exam Portal

**Version:** 1.0  
**Status:** Draft for Review  
**Scope:** Threat Model, Authentication, RBAC, RLS, Anti-Tampering, Child Privacy

---

## 1. Security Posture & Baseline Gaps

### `[Current]` Identified Gaps in Repository Baseline
1. **Pre-Submission Answer-Key Exposure (`SEC-001`):** `supabase/migrations/001_initial_schema.sql` stores `correct_option` and `explanation` on `questions`, and `lib/examService.ts` selects `*`, shipping answers inside Next.js RSC props to `TestExamClient.tsx` before the student submits.
2. **Unauthenticated Attempt Manipulation (`SEC-002`):** `001_initial_schema.sql` allows `INSERT WITH CHECK (true)` and `SELECT`/`UPDATE` on `user_attempts` whenever `user_id IS NULL`. Any client using the public `NEXT_PUBLIC_SUPABASE_ANON_KEY` could read or tamper with guest attempts (`score`, `is_submitted`).
3. **Client-Trusted Timing (`SEC-005`):** `useCBT.ts` manages the countdown in `localStorage`, and `TestExamClient.tsx` sends client-computed `startedAt` and `completedAt` to `POST /api/submit-test`.
4. **Unchecked Paper ID / Missing Idempotency (`SEC-006`):** `POST /api/submit-test` accepts repeated submissions without an idempotency key or attempt lock.

---

## 2. Threat Model & Trust Boundaries

```mermaid
flowchart LR
    Untrusted["Untrusted Zone: Browser / Client / LocalStorage / AI Output"]
    Boundary["Trust Boundary: WAF + Next.js API Auth & Validation"]
    Trusted["Trusted Zone: Next.js Server + Domain Logic + Privileged DB Client"]
    Data["Protected Zone: PostgreSQL RLS + Object Storage + Secrets"]

    Untrusted -->|"JWT + Idempotency Keys (No Direct Privileged DB)"| Boundary
    Boundary --> Trusted
    Trusted -->|"Parameterized Queries / Signed URLs"| Data
```

### Core Security Rules
1. **Browser Never Talks Directly to Privileged Data:** Clients invoke Next.js API Route Handlers; `SUPABASE_SERVICE_ROLE_KEY` must never carry `NEXT_PUBLIC_` or be imported in client modules.
2. **Untrusted Inputs:** All browser payloads (responses, timestamps, `paperId`), uploaded PDFs, and Gemini AI JSON outputs are treated as untrusted and validated strictly on the server.
3. **Defense in Depth:** Application-level authorization (RBAC + ownership checks) is primary; PostgreSQL RLS is mandatory secondary enforcement.

---

## 3. Security Requirements

| ID | Requirement | Controls & Implementation |
| :--- | :--- | :--- |
| **SEC-001** | **Zero Pre-Submission Answer-Key Leakage** | Isolate `correct_option`, marking rules, and `explanation` in `question_answer_keys` with zero public/student RLS policies. Public question endpoints return `PublicQuestion` DTOs only. Review mode and `/results/[attemptId]` read keys strictly after `status = 'EVALUATED'`. |
| **SEC-002** | **Authenticated Student Sessions** | Production exams require verified student authentication (JWT HTTP-only cookies or verified session). Remove permissive `user_id IS NULL` RLS policies prior to Phase 2/5 launch. |
| **SEC-003** | **Role-Based Access Control (RBAC)** | Enforce role checks in every API handler and Server Action; students can only read published papers and their own attempts/results. |
| **SEC-004** | **Attempt & Deadline Integrity** | Server sets `started_at` and `expires_at` upon `StartAttempt`. Submissions arriving after `expires_at` are rejected or evaluated strictly against responses synced prior to `expires_at` (zero grace period). |
| **SEC-005** | **Client-Side Scoring Prohibition** | Never accept `score`, `marks`, `isCorrect`, or `completedAt` from the client as authoritative. All scoring executes inside server transactions. |
| **SEC-006** | **Idempotent & Single-Session Attempts** | `POST /api/attempts/[id]/submit` requires an idempotency key and row-level lock (`FOR UPDATE`). Single active tab enforced via `active_session_token` conflict checks. |
| **SEC-007** | **API Rate Limiting & Abuse Protection** | Apply WAF + per-user/IP rate limits on auth, attempt creation, sync, submit, and PDF upload endpoints. |
| **SEC-008** | **PDF Upload & Media Security** | Validate file extension, MIME type, magic bytes (`%PDF-`), max file size, and virus/malware scan (where supported); store raw PDFs in private buckets and serve diagrams via scoped/signed URLs. |
| **SEC-009** | **Immutable Admin Audit Logging** | Log every role change, paper publish, answer-key revision, re-evaluation, and deletion with `actor_id`, timestamp, and before/after metadata. |
| **SEC-010** | **XSS & KaTeX Injection Safety** | Sanitize or strictly parse question text and AI-extracted LaTeX before rendering via `katex.renderToString` (`MathText.tsx`), ensuring raw HTML injection is blocked (`trust: false` in KaTeX options). |
| **SEC-011** | **Child Privacy & Consent (Ages 10–14)** | Zero ads, zero third-party ad pixels/behavioral analytics, minimal PII, no public leaderboards, and legally reviewed parental consent + data deletion flows before production launch. |

---

## 4. Role-Based Access Control (RBAC) Matrix

| Capability | Student | Parent / Guardian *(Future)* | Content Manager | Reviewer | Admin |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Browse published exams/papers | Yes | Linked child view | Yes | Yes | Yes |
| Start/sync/submit own attempts | Yes | No | No | No | No |
| View own results & answer keys (post-eval) | Yes | Linked child only | No | No | Audit only |
| Upload source PDFs & trigger ingestion | No | No | Yes | No | Yes |
| Edit draft questions / diagrams | No | No | Yes | Yes | Yes |
| Approve & publish content (`reviewer !== preparer`) | No | No | No (if preparer) | Yes | Yes (if not preparer) |
| Manage roles, exams & re-evaluations | No | No | No | No | Yes |
| View `admin_audit_logs` | No | No | No | Read own | Yes |

---

## 5. Authentication, Session & Secret Management

- **Session Handling:** Use Supabase Auth (or OIDC-compatible JWT provider) with short-lived access tokens, refresh token rotation, HTTP-only secure cookies for SSR/Route Handlers, and CSRF protection on state-changing routes.
- **Privileged Server Client:** Create `lib/supabaseServer.ts` guarded with runtime checks (`if (typeof window !== 'undefined') throw ...`) to isolate `SUPABASE_SERVICE_ROLE_KEY` exclusively to server handlers and Python workers.
- **Secrets Management:** Store secrets in environment/cloud secret manager (`SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, DB credentials); never commit `.env.local`; rotate keys periodically and immediately upon suspected exposure.

---

## 6. Child Privacy & Data Minimization (Launch Blocker)

Because core users are children aged **10–14**, the following are **mandatory production launch gates**:
1. **Minimal PII:** Avoid collecting sensitive fields (home address, Aadhaar/ID numbers, phone numbers unless required for guardian verification).
2. **Parental Consent:** Design and legally validate verifiable guardian consent under India's Digital Personal Data Protection (DPDP) Act before opening public registration (`OD-PRD-01`).
3. **No Behavioral Profiling or Ads:** Zero third-party advertising SDKs, retargeting pixels, or cross-site trackers (`FR-013`).
4. **No Public Rankings:** Student scores and attempt histories are strictly private to the student (and verified guardian in future scope).
5. **Right to Erasure & Retention:** Automated deletion/anonymization capability for student profiles and attempt histories upon verified request.

---

## 7. Backup, Recovery & Security Testing

- **Backups:** Automated daily PostgreSQL snapshots + Point-in-Time Recovery (PITR) enabled prior to production launch; quarterly restore drills into a staging database.
- **Security Testing:** Automated RLS cross-tenant tests, pre-submission network payload assertions (verifying `correct_option` is absent), duplicate-submit concurrency tests, and static dependency/secret scanning in CI.

---

## 8. Production Launch Security Checklist

- [ ] `question_answer_keys` separated and verified inaccessible via `anon` and student `authenticated` keys.
- [ ] Permissive `user_id IS NULL` policies removed from `user_attempts`.
- [ ] `SUPABASE_SERVICE_ROLE_KEY` absent from all client bundles (`next build` bundle check).
- [ ] KaTeX configured with `trust: false` and HTML escaping verified against XSS payloads.
- [ ] Rate limiting enabled on `/api/attempts/*`, `/api/submit-test`, auth, and upload endpoints.
- [ ] Four-eyes publication check enforced at both application and DB constraint layers.
- [ ] Child privacy policy, parental consent flow, and legal sign-off completed.
- [ ] Automated DB backup & PITR restore drill verified.

---

## 9. Open Decisions

| ID | Topic | Unresolved Decision |
| :--- | :--- | :--- |
| **OD-SEC-01** | **Student Auth Mechanism** | Email/magic-link vs. guardian-managed username + PIN/password vs. phone OTP for 10–14 age group without personal smartphones. |
| **OD-SEC-02** | **Anonymous Trial Mode** | Whether to keep a strictly non-persisted client-only 5-question demo on `/` or require lightweight sign-in for all exams. |
| **OD-SEC-03** | **Rate Limiting Backend** | Edge WAF rate limiting vs. Upstash/Redis sliding-window limiter inside Next.js API middleware. |
