# Security & Child Privacy Specification — Exam Portal

**Version:** 1.3
**Status:** Draft for Review
**Scope:** Threat Model, Guardian/Student Auth (`OD-SEC-01`), RBAC, Supabase JWT vs. `service_role`, RLS, Anti-Tampering, Child Privacy & Recovery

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
3. **Supabase Access Separation & Why `auth.uid()` Does Not Authenticate Student Sessions:**
   - **Public / Provider-Authenticated JWT Client:** Used strictly for public published paper catalog queries (`PUBLIC_QUESTION_COLUMNS` only) and provider-authenticated identity checks (such as Supabase Auth guardian email sessions).
   - **Opaque Student Sessions + Privileged `service_role` Access:** Because student `username + PIN` accounts use opaque server-managed `auth_sessions` tokens rather than Supabase Auth JWTs, Supabase's `auth.uid()` evaluates to `NULL` on student requests and **does not authenticate custom student sessions**. Therefore, **all student-owned reads and mutations** (`user_attempts`, `attempt_responses`, `attempt_evaluations`, `attempt_evaluation_items`, `bookmarked_questions`), server-side scoring against `question_answer_keys`, evaluation revision writes, background `TIME_EXPIRED` auto-submission, and RBAC-verified admin/ingestion operations execute through authenticated Next.js backend handlers using `service_role` **only after** verifying the opaque session token (or guardian/staff auth token), `RBAC`, active consent, and resource ownership (`user_id === session.user_id`) in application code. Direct `anon` / client access to student records remains blocked by Stage B RLS.
4. **Untrusted Inputs:** All browser payloads (responses, timestamps, `paperId`), uploaded PDFs, and Gemini AI JSON outputs (including confidence scores) are treated as untrusted and validated strictly on the server.

---

## 3. Security Requirements

| ID | Requirement | Controls & Implementation |
| :--- | :--- | :--- |
| **SEC-001** | **Zero Pre-Submission Answer-Key Leakage** | Isolate `correct_option`, marking rules, and `explanation` in `question_answer_keys` with zero public/student RLS policies. Public question endpoints return `PublicQuestion` DTOs only. Review mode and `/results/[attemptId]` read keys strictly after `status = 'EVALUATED'`. |
| **SEC-002** | **Authenticated Guardian & Student Sessions (`OD-SEC-01`)** | Guardians register via email (Supabase Auth), while students sign in with unique `username + PIN` into **opaque, short-lived, revocable server-managed sessions** (`auth_sessions`, `HTTP-only` cookies on Web; never sharing a guardian session for student exam attempts). Because student sessions are opaque rather than Supabase Auth JWTs (`auth.uid()` is `NULL`), Next.js APIs authenticate student sessions and enforce ownership before reading/writing student data via `service_role`. Direct client/anonymous `user_attempts` access is blocked (`004_stage_b_privilege_lockdown.sql`). |
| **SEC-003** | **Role-Based Access Control (RBAC) + App Auth** | Enforce explicit authentication, role checks, and resource-ownership verification in every API handler and Server Action before invoking `service_role` or user-scoped clients; RLS serves as secondary defense. |
| **SEC-004** | **Attempt & Deadline Integrity** | Server sets `started_at` and `expires_at` upon `StartAttempt` using the server's authoritative UTC clock with **zero grace period**. Any submission when `now >= expires_at` (including exact deadline) triggers automatic submission with `submission_reason = TIME_EXPIRED` using the last successfully synchronized responses. |
| **SEC-005** | **Client-Side Scoring Prohibition** | Never accept `score`, `marks`, `isCorrect`, or `completedAt` from the client as authoritative. All scoring executes inside server transactions and writes immutable `attempt_evaluations` revisions. |
| **SEC-006** | **Idempotent, Concurrency-Safe & Isolated Attempt Sessions** | `POST /api/attempts/[id]/submit` and background expiry sweeps acquire a row lock (`FOR UPDATE`), execute `WHERE status = 'IN_PROGRESS'`, and use `(attempt_id, idempotency_key)` + `request_hash` checks (matching retries return the single result; mismatched payloads return `422` / `409`). Attempt synchronization ownership is controlled strictly by `active_session_token` (`409 Conflict` on stale tokens; explicit takeover audited), kept separate from auth/device tokens. |
| **SEC-007** | **API Rate Limiting, Replay & Abuse Protection** | Apply WAF + per-user/IP rate limits on auth, attempt creation, sync, submit, and PDF/media upload endpoints; enforce idempotency keys and `request_hash` checks to prevent replay mutations. Client IP resolution (`lib/studentAuthServer.ts` `extractClientIp`) defaults to `EXAM_PORTAL_TRUSTED_PROXY_MODE=none` (`direct-unverified`, ignoring untrusted forwarding headers); `xff_rightmost` (`EXAM_PORTAL_TRUSTED_PROXY_HOPS` `1..10`) requires verified ingress where `N` trusted proxies append peer IPs and direct public bypass is firewall-blocked, and must remain disabled in production until hosting ingress (`OD-ARCH-01`) is verified. |
| **SEC-008** | **File Upload & Media Access Security** | Validate file extension, MIME type, magic bytes (`%PDF-`/image headers), max file size, and SHA-256 hash; store raw PDFs and uploaded sheets in private buckets and issue short-lived signed URLs for media access and uploads. |
| **SEC-009** | **Immutable Admin & Log Hygiene** | Log every role change, paper publish, answer-key revision, classification/expected-count verification and source-PDF comparison attestation (`023`/`024`), evaluation revision (`re-evaluation`), device revocation, and deletion with `actor_id` and timestamp; never write auth tokens, PII secrets, or answer keys to application logs. Phase 4.2 write RPCs enforce DB-side `public.profiles` active-staff and `public.user_roles` checks (`assert_active_staff_role`), and coverage reporting RPCs (`admin_get_content_coverage_raw`, `admin_get_paper_readiness_detail_raw`) execute as read-only `STABLE SECURITY INVOKER` restricted strictly to `service_role` behind `authenticateAdminRequest()` + `assertSafeCoverageReportPayload()` with zero answer-key projection. |
| **SEC-010** | **XSS & KaTeX Injection Safety** | Sanitize or strictly parse question text and AI-extracted LaTeX before rendering via `katex.renderToString` (`components/exam/MathText.tsx`), ensuring raw HTML injection is blocked (`trust: false` in KaTeX options). |
| **SEC-011** | **Child Privacy, Verifiable Consent & Recovery (Ages 10–14, All Platforms)** | Zero ads, zero third-party ad pixels/behavioral tracking across Web and future Android/iOS apps, minimal PII (no required student email/phone), no public leaderboards, explicit verifiable guardian consent & withdrawal, guardian-controlled PIN reset/recovery/deactivation, and verifiable right-to-erasure workflows prior to production launch. |
| **SEC-012** | **Auth/Device Session Security (`Phase 9` Mobile)** | OAuth 2.0 / OIDC Authorization Code Flow with PKCE (for supported IdP flows) or short-lived device-bound tokens from the shared server auth service, Android Keystore / iOS Keychain token storage, refresh rotation, logout, and remote device/session revocation sharing the same provider-independent identity model—kept strictly separate from attempt `active_session_token` lifecycles. |
| **SEC-013** | **Student PIN Credential Protection & Lockout** | Never store student PINs in plaintext or log raw/masked PINs or recovery tokens. Hash PINs with salted memory-hard KDF (`Argon2id` or `scrypt`), verify in constant time, and enforce per-username + per-IP rate limiting, exponential backoff, and temporary lockout (requiring cooldown or guardian PIN reset) against brute-force guessing. |

---

## 4. Role-Based Access Control (RBAC) Matrix

| Capability | Student | Parent / Guardian | Content Manager | Reviewer | Admin |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Register, verify email & grant/withdraw child consent (`Phase 2+`) | No | Yes | No | No | Audit only |
| Provision/link children, reset child PIN, recover & deactivate (`1 -> N`, `Phase 2+`) | No | Linked children only | No | No | Support/Audit |
| Browse published exams/papers | Yes | Linked child view *(Phase 9 portal)* | Yes | Yes | Yes |
| Start/sync/submit own attempts | Yes | **No** *(never shared session)* | No | No | No |
| View own results & answer keys (post-eval) | Yes | Linked child progress *(Phase 9)* | No | No | Audit only |
| Upload source PDFs & trigger ingestion | No | No | Yes | No | Yes |
| Edit draft questions / diagrams | No | No | Yes | Yes | Yes |
| Approve & publish content (`reviewer !== preparer`) | No | No | No (if preparer) | Yes | Yes (if not preparer) |
| Manage roles, exams & re-evaluations | No | No | No | No | Yes |
| View `admin_audit_logs` | No | No | No | Read own | Yes |

---

## 5. Authentication, Session & Secret Management

- **Provider-Independent Identity + Guardian/Student Onboarding Architecture (`OD-SEC-01`):**
  - Keep core identity (`accounts` / `profiles`, `user_roles`, `guardian_student_links`, `consent_records`, `auth_sessions`) decoupled from external auth providers so **Supabase Auth** handles guardian email verification/login initially while a **server-side student credential/session service** handles student `username + PIN` login (and future **school-managed accounts / institutional SSO** can plug into the same identity model without touching exam/attempt logic).
  - **Guardian Auth (`Verified Email`):** Guardians register and authenticate with verified email (`Supabase Auth`), prove consent, create/link `1..N` student accounts, reset student PINs, and manage recovery or deactivation.
  - **Student Auth (`Unique Username + PIN`):** Students sign in through `POST /api/auth/student/login` without personal email ownership. Student credentials are verified exclusively on the server against salted memory-hard hashes (`Argon2id` or `scrypt`), gated behind active account + active consent status, per-username/per-IP rate limits, and progressive account lockout.
  - **No Shared Guardian Session for Exams:** Guardian sessions are strictly forbidden from starting, syncing, or submitting student exam attempts (`403`). On shared family devices, a student explicitly signs into their own short-lived student session.
- **Separated Session Lifecycles (Guardian Auth vs. Student Auth vs. Attempt Session):**
  - **Guardian Authentication Session:** Identifies the guardian (`role = guardian`) for parent onboarding, consent management, multi-child provisioning, PIN resets, recovery, and deactivation.
  - **Student Authentication / Device Session (Opaque Identity Layer):** Short-lived, revocable opaque session persisted as `token_hash` in PostgreSQL `auth_sessions` (`HTTP-only`, `SameSite=Lax`, `Secure` cookies on Web; `Android Keystore` / `iOS Keychain` token storage on future Mobile). Because this is **not** a Supabase Auth session (`auth.uid()` is `NULL`), student reads (attempts, results, bookmarks) and writes execute strictly through Next.js APIs using `service_role` after validating the opaque session token, active `consent_records`, `student` role, and `user_id` ownership. Resetting a student PIN, withdrawing consent, deactivating the student account, or revoking a device immediately invalidates active `auth_sessions` (`401` on subsequent API calls).
  - **Examination Attempt Session (`active_session_token`, Attempt Concurrency Layer per `ADR-004`):** Controls synchronization ownership for a specific attempt, prevents stale tabs or devices from overwriting newer responses (`409 Conflict` for stale tokens), and supports explicit attempt-session takeover with audit history (`TAB_TAKEOVER`).
  - **Strict Isolation Rule:** Authentication/device sessions and examination attempt sessions must never share an ambiguous token lifecycle. Remote device revocation, PIN resets, or guardian deactivation blocks further API calls from revoked sessions, and must **never** silently rewrite, extend, or bypass an examination attempt's server-authoritative UTC deadline (`now >= expires_at`, zero grace period), idempotency rules, or automatic submission (`TIME_EXPIRED`) of the last successfully synchronized answers.
- **Credential & Log Hygiene:** Never store student PINs in plaintext or reversible form. Never emit PINs, credential hashes, session tokens, OTPs, recovery links, or PII secrets into application logs, analytics, or client props.
- **Privileged Server Client:** Create `lib/supabaseServer.ts` guarded with runtime checks (`if (typeof window !== 'undefined') throw ...`) to isolate `SUPABASE_SERVICE_ROLE_KEY` exclusively to authorized server handlers and workers.
- **Secrets Management:** Store secrets in environment/cloud secret manager (`SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, PIN pepper/session signing keys, DB credentials); never commit `.env.local`; never embed secrets in web bundles or mobile binaries (`APK`/`IPA`); rotate keys periodically and immediately upon suspected exposure.

---

## 6. Child Privacy, Verifiable Consent & Account Recovery (Ages 10–14)

Because core users are children aged **10–14**, the following controls are mandatory architecture requirements and **production launch blockers**:
1. **Minimal PII:** Student profiles collect **zero required personal email or phone number**—storing only unique `username`, non-identifying `display_name`/nickname, target class (`6 | 9`), and optional age-bracket/birth-year flag (`NFR-008`). Guardian contact metadata lives solely on the guardian record.
2. **Verifiable Guardian Onboarding & Consent (`consent_records`, `OD-PRD-01` Launch Gate):**
   - **Email Possession vs. Statutory Parental Consent:** Verifying a guardian's email address proves possession/control of that email inbox only—it does **not**, by itself, prove that the account holder is an adult or the child's legally authorized parent/guardian under India's **Digital Personal Data Protection (DPDP) Act**.
   - **Phase 2 Scope Restriction:** Phase 2 implements the technical `consent_records` gating model (requiring a `granted` consent record linked to an email-verified guardian attestation before a student account activates in controlled dev/staging tests), **but Phase 2 must NOT treat email verification as final legal DPDP approval or open public student onboarding before `OD-PRD-01` is resolved** with an approved statutory verifiable-parental-consent mechanism and legal sign-off (mandatory before Phase 6 / public registration).
   - Guardians may withdraw consent at any time (`consent_status = 'withdrawn'`), which immediately revokes active student sessions and blocks future logins/exam starts.
3. **No Behavioral Profiling or Ads:** Zero third-party advertising SDKs, retargeting pixels, or cross-site trackers (`FR-013`).
4. **No Public Rankings:** Student scores and attempt histories are strictly private to the student (and linked guardian where explicitly permitted).
5. **Guardian-Controlled Account Recovery & PIN Reset:**
   - Because children may forget PINs or trigger lockout after failed attempts, guardians recover access by authenticating with their verified email (plus fresh step-up email OTP/re-auth check) and issuing a **PIN reset** (`POST /api/guardian/students/[studentId]/reset-pin`) or unlocking a temporarily locked child profile.
   - Every PIN reset replaces the stored `Argon2id`/`scrypt` hash, clears failure lockout counters, revokes all prior student sessions, and records an immutable audit event (`actor_id = guardian`, **no PIN value logged**).
   - Guardians may deactivate a child account (reversible pause preserving history) or submit a verified **Right to Erasure** request.
6. **Right to Erasure & Retention:** Automated verified deletion/anonymization capability (executed via restricted server/PostgreSQL erasure workflows—never via client-settable bypass GUCs) removes or irreversibly anonymizes student PII, credentials, consent proofs (subject to statutory audit-log retention limits), and linked attempt histories upon verified guardian request.

---

## 7. Backup, Recovery & Security Testing

- **Backups:** Automated daily PostgreSQL snapshots + Point-in-Time Recovery (PITR) enabled prior to production launch; quarterly restore drills into a staging database.
- **Security Testing:** Automated RLS cross-tenant tests, pre-submission network payload assertions (verifying `correct_option` is absent), duplicate/concurrent submit-and-expiry tests, app-layer RBAC bypass tests on `service_role` routes, and static dependency/secret scanning.

---

## 8. Production Launch Security Checklist

- [x] `question_answer_keys` separated and verified inaccessible via `anon` and student `authenticated` keys (`002` + `004` Stage B).
- [x] Permissive `user_id IS NULL` policies removed from `user_attempts` (`002` + `004` Stage B).
- [ ] All `service_role` routes verified to enforce explicit auth, RBAC, and ownership checks prior to DB calls (submission/sync routes verified in Phase 1; guardian/student/admin routes planned Phases 2–3).
- [x] `SUPABASE_SERVICE_ROLE_KEY` absent from all client bundles (`npm run verify:bundle`).
- [ ] Student PIN hashing (`Argon2id`/`scrypt`), zero PIN log leakage, and progressive lockout/rate-limiting verified (`Phase 2`).
- [ ] Separated guardian vs. student auth sessions verified (guardian session blocked from taking/mutating student exam attempts, `Phase 2`).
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
| **OD-SEC-01** | **Student Auth Mechanism** | **Resolved (`Option 3`, `ADR-003`):** Guardian registers via verified email (Supabase Auth initially) and provisions/manages `1..N` child accounts (`username + PIN`); students log in with `username + PIN` via a server-side credential/session service (salted memory-hard hash, lockout/rate limits, short-lived revocable sessions separate from guardian sessions and `active_session_token`, extensible to school-managed accounts). |
| **OD-SEC-02** | **Anonymous Trial Mode** | Whether to keep a strictly non-persisted client-only 5-question demo on `/` or require lightweight sign-in for all exams. |
| **OD-SEC-03** | **Rate Limiting Backend** | Edge WAF rate limiting vs. Redis sliding-window limiter inside Next.js API middleware. |
