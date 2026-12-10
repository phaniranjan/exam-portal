# Security & Child Privacy Specification — Exam Portal

**Version:** 1.2
**Status:** Draft for Review
**Scope:** Threat Model, Authentication (Web & Future Mobile PKCE), RBAC, Supabase JWT vs. `service_role`, RLS, Anti-Tampering, Child Privacy

---

## 1. Security Posture & Baseline Gaps

### `[Current]` Identified Gaps in Repository Baseline
1. **Pre-Submission Answer-Key Exposure (`SEC-001`):** `supabase/migrations/001_initial_schema.sql` stores `correct_option` and `explanation` on `questions`, and `lib/examService.ts` selects `*`, shipping answers inside Next.js RSC props to `components/exam/TestExamClient.tsx` before the student submits.
2. **Unauthenticated Attempt Manipulation (`SEC-002`):** `supabase/migrations/001_initial_schema.sql` allows `INSERT WITH CHECK (true)` and `SELECT`/`UPDATE` on `user_attempts` whenever `user_id IS NULL`. Any client using the public `NEXT_PUBLIC_SUPABASE_ANON_KEY` could read or tamper with guest attempts (`score`, `is_submitted`).
3. **Client-Trusted Timing (`SEC-005`):** `hooks/useCBT.ts` manages the countdown in `localStorage`, and `TestExamClient.tsx` sends client-computed `startedAt` and `completedAt` to `POST /api/submit-test`.
4. **Unchecked Paper ID / Missing Idempotency (`SEC-006`):** `app/api/submit-test/route.ts` accepts repeated submissions without an idempotency key, concurrency lock, or authoritative deadline check.

---

## 2. Threat Model & Trust Boundaries

```mermaid
flowchart LR
    Untrusted["Untrusted Zone: Browser / Client / LocalStorage / AI Output"]
    Boundary["Trust Boundary: WAF + Next.js API Auth, RBAC & Validation"]
    Trusted["Trusted Zone: Next.js Server + Domain Logic + Privileged Server Client"]
    Data["Protected Zone: PostgreSQL RLS + Object Storage + Secrets"]

    Untrusted -->|"User JWT + Idempotency Keys (No Direct Privileged DB)"| Boundary
    Boundary -->|"User-Scoped JWT Client (RLS Enforced) or Verified Privileged Op"| Trusted
    Trusted -->|"Parameterized Queries / Signed URLs"| Data
```

### Core Security Rules & Supabase Access Separation
1. **Clients Never Talk Directly to Privileged Data:** Web and future Android/iOS clients invoke authenticated HTTPS APIs (`Next.js API Route Handlers`) only—no mobile client may access PostgreSQL or Supabase privileged functionality directly. `SUPABASE_SERVICE_ROLE_KEY`, database credentials, and internal secrets must **never** carry `NEXT_PUBLIC_`, must never be imported in client modules, and must never be embedded in browser bundles or Android/iOS application binaries (`APK`/`IPA`).
2. **`service_role` Bypasses RLS:** **Supabase `service_role` completely bypasses all PostgreSQL Row Level Security (RLS) policies.** Therefore, **every** server-side operation using a `service_role` client (`lib/supabaseServer.ts`) **must first perform explicit application-level authentication, role (`RBAC`), and resource-ownership checks** before executing any query or mutation.
3. **User-Scoped JWT vs. Privileged Server Access:**
   - **User-Scoped JWT Client:** Used for student-owned reads (e.g., reading own attempts, evaluation history, bookmarks, or published papers), where PostgreSQL RLS enforces `auth.uid() = user_id` as a second line of defense.
   - **Privileged `service_role` Client:** Restricted exclusively to server-side scoring against `question_answer_keys`, writing `attempt_evaluations`, background `TIME_EXPIRED` auto-submission, and RBAC-verified admin/ingestion operations.
4. **Untrusted Inputs:** All browser payloads (responses, timestamps, `paperId`), uploaded PDFs, and Gemini AI JSON outputs (including confidence scores) are treated as untrusted and validated strictly on the server.

---

## 3. Security Requirements

| ID | Requirement | Controls & Implementation |
| :--- | :--- | :--- |
| **SEC-001** | **Zero Pre-Submission Answer-Key Leakage** | Isolate `correct_option`, marking rules, and `explanation` in `question_answer_keys` with zero public/student RLS policies. Public question endpoints return `PublicQuestion` DTOs only. Review mode and `/results/[attemptId]` read keys strictly after `status = 'EVALUATED'`. |
| **SEC-002** | **Authenticated Student Sessions** | Production exams require verified student authentication (JWT HTTP-only cookies or verified session). Remove permissive `user_id IS NULL` RLS policies prior to Phase 2/5 launch. |
| **SEC-003** | **Role-Based Access Control (RBAC) + App Auth** | Enforce explicit authentication, role checks, and resource-ownership verification in every API handler and Server Action before invoking `service_role` or user-scoped clients; RLS serves as secondary defense. |
| **SEC-004** | **Attempt & Deadline Integrity** | Server sets `started_at` and `expires_at` upon `StartAttempt` using the server's authoritative UTC clock with **zero grace period**. Any submission when `now >= expires_at` (including exact deadline) triggers automatic submission with `submission_reason = TIME_EXPIRED` using the last successfully synchronized responses. |
| **SEC-005** | **Client-Side Scoring Prohibition** | Never accept `score`, `marks`, `isCorrect`, or `completedAt` from the client as authoritative. All scoring executes inside server transactions and writes immutable `attempt_evaluations` revisions. |
| **SEC-006** | **Idempotent, Concurrency-Safe & Isolated Attempt Sessions** | `POST /api/attempts/[id]/submit` and background expiry sweeps acquire a row lock (`FOR UPDATE`), execute `WHERE status = 'IN_PROGRESS'`, and use `(attempt_id, idempotency_key)` + `request_hash` checks (matching retries return the single result; mismatched payloads return `422` / `409`). Attempt synchronization ownership is controlled strictly by `active_session_token` (`409 Conflict` on stale tokens; explicit takeover audited), kept separate from auth/device tokens. |
| **SEC-007** | **API Rate Limiting, Replay & Abuse Protection** | Apply WAF + per-user/IP rate limits on auth, attempt creation, sync, submit, and PDF/media upload endpoints; enforce idempotency keys and `request_hash` checks to prevent replay mutations. |
| **SEC-008** | **File Upload & Media Access Security** | Validate file extension, MIME type, magic bytes (`%PDF-`/image headers), max file size, and SHA-256 hash; store raw PDFs and uploaded sheets in private buckets and issue short-lived signed URLs for media access and uploads. |
| **SEC-009** | **Immutable Admin & Log Hygiene** | Log every role change, paper publish, answer-key revision, evaluation revision (`re-evaluation`), device revocation, and deletion with `actor_id` and timestamp; never write auth tokens, PII secrets, or answer keys to application logs. |
| **SEC-010** | **XSS & KaTeX Injection Safety** | Sanitize or strictly parse question text and AI-extracted LaTeX before rendering via `katex.renderToString` (`components/exam/MathText.tsx`), ensuring raw HTML injection is blocked (`trust: false` in KaTeX options). |
| **SEC-011** | **Child Privacy & Consent (Ages 10–14, All Platforms)** | Zero ads, zero third-party ad pixels/behavioral tracking across Web and future Android/iOS apps, minimal PII, no public leaderboards, and legally reviewed parental consent + data deletion flows before production launch. |
| **SEC-012** | **Auth/Device Session Security (`Phase 9` Mobile)** | OAuth 2.0 / OIDC Authorization Code Flow with PKCE (where supported), Android Keystore / iOS Keychain token storage, refresh rotation, logout, and remote device/session revocation sharing the same backend identity and RBAC model—kept strictly separate from attempt `active_session_token` lifecycles. |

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

- **Separated Session Lifecycles (Authentication Session vs. Examination Attempt Session):**
  - **Authentication / Device Session (Identity Layer):** Identifies the authenticated user and device, manages short-lived access tokens and refresh tokens (`HTTP-only` secure cookies + CSRF protection on Web; OAuth 2.0 / OIDC + PKCE with **Android Keystore-backed encrypted storage** and **iOS Keychain** on future Mobile—never plain `SharedPreferences`/`AsyncStorage`/`UserDefaults`), and supports logout, refresh-token rotation/revocation, and remote device/session revocation so revoked devices cannot make further authenticated API calls.
  - **Examination Attempt Session (`active_session_token`, Attempt Concurrency Layer per `ADR-004`):** Controls synchronization ownership for a specific attempt, prevents stale tabs or devices from overwriting newer responses (`409 Conflict` for stale tokens), and supports explicit attempt-session takeover with audit history (`TAB_TAKEOVER`).
  - **Strict Isolation Rule:** Authentication/device sessions and examination attempt sessions must never share an ambiguous token lifecycle. Remote device revocation blocks further API calls from that revoked device, and must **never** silently rewrite, extend, or bypass an examination attempt's server-authoritative UTC deadline (`now >= expires_at`, zero grace period), idempotency rules, or automatic submission (`TIME_EXPIRED`) of the last successfully synchronized answers.
- **Privileged Server Client:** Create `lib/supabaseServer.ts` guarded with runtime checks (`if (typeof window !== 'undefined') throw ...`) to isolate `SUPABASE_SERVICE_ROLE_KEY` exclusively to authorized server handlers and workers.
- **Secrets Management:** Store secrets in environment/cloud secret manager (`SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, DB credentials); never commit `.env.local`; never embed secrets in web bundles or mobile binaries (`APK`/`IPA`); rotate keys periodically and immediately upon suspected exposure.

---

## 6. Child Privacy & Data Minimization (Production Launch Blocker)

Because core users are children aged **10–14**, the following are **mandatory production launch blockers**:
1. **Minimal PII:** Avoid collecting sensitive fields beyond what is strictly needed.
2. **Parental Consent:** Design and legally validate verifiable guardian consent under India's Digital Personal Data Protection (DPDP) Act before opening public registration (`OD-PRD-01`).
3. **No Behavioral Profiling or Ads:** Zero third-party advertising SDKs, retargeting pixels, or cross-site trackers (`FR-013`).
4. **No Public Rankings:** Student scores and attempt histories are strictly private to the student (and verified guardian in future scope).
5. **Right to Erasure & Retention:** Automated deletion/anonymization capability for student profiles and attempt histories upon verified request.

---

## 7. Backup, Recovery & Security Testing

- **Backups:** Automated daily PostgreSQL snapshots + Point-in-Time Recovery (PITR) enabled prior to production launch; quarterly restore drills into a staging database.
- **Security Testing:** Automated RLS cross-tenant tests, pre-submission network payload assertions (verifying `correct_option` is absent), duplicate/concurrent submit-and-expiry tests, app-layer RBAC bypass tests on `service_role` routes, and static dependency/secret scanning.

---

## 8. Production Launch Security Checklist

- [ ] `question_answer_keys` separated and verified inaccessible via `anon` and student `authenticated` keys.
- [ ] Permissive `user_id IS NULL` policies removed from `user_attempts`.
- [ ] All `service_role` routes verified to enforce explicit auth, RBAC, and ownership checks prior to DB calls.
- [ ] `SUPABASE_SERVICE_ROLE_KEY` absent from all client bundles (`next build` bundle check).
- [ ] KaTeX configured with `trust: false` and HTML escaping verified against XSS payloads.
- [ ] Rate limiting enabled on `/api/attempts/*`, `/api/submit-test`, auth, and upload endpoints.
- [ ] Four-eyes publication check enforced at both application and DB constraint layers.
- [ ] Child privacy policy, parental consent flow, and legal sign-off completed.
- [ ] Zero sensitive tokens, PII secrets, or answer keys present in structured logs.
- [ ] Automated DB backup & PITR restore drill verified.

### Future Mobile Launch Security Checklist (`Phase 9`)
- [ ] OAuth 2.0 / OIDC + PKCE verified on Android and iOS clients.
- [ ] Tokens verified in Android Keystore / iOS Keychain; zero secrets in `APK`/`IPA` binaries.
- [ ] Remote device revocation verified to block subsequent API calls (`401`) without altering attempt `expires_at`, `status`, or `TIME_EXPIRED` auto-submission; multi-device `active_session_token` `409 Conflict` and explicit takeover verified separately.
- [ ] Child-privacy compliance (zero ad SDKs/trackers) verified across mobile app builds and store manifests.

---

## 9. Open Decisions

| ID | Topic | Unresolved Decision |
| :--- | :--- | :--- |
| **OD-SEC-01** | **Student Auth Mechanism** | Email/magic-link vs. guardian-managed username + PIN/password vs. phone OTP for 10–14 age group without personal smartphones. |
| **OD-SEC-02** | **Anonymous Trial Mode** | Whether to keep a strictly non-persisted client-only 5-question demo on `/` or require lightweight sign-in for all exams. |
| **OD-SEC-03** | **Rate Limiting Backend** | Edge WAF rate limiting vs. Redis sliding-window limiter inside Next.js API middleware. |
