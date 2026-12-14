# Phase 5.3 — Production Readiness, Security & Resilience Validation

**Status:** Engineering Validation Implemented (Closed Student Pilot **NOT AUTHORIZED** pending open infrastructure/staging/DPDP gates)  
**Scope:** Application, API, Database/RLS, CBT Exam Integrity, Auth/Session Security, Resilience, Logical Backup/Restore Verification, and Operational Observability  
**Open Decisions Preserved (Unresolved):** `OD-ARCH-01`, `OD-TEST-01`, `OD-TEST-02`, `OD-PRD-01`, `OD-OPS-01`, `OD-SEC-01`

---

## 1. Repository Security & Resilience Audit Summary

Inspecting the repository baseline (`main` at `e07956e`, post-PR #46) confirmed strong foundational protections (`question_answer_keys` isolation in `002`, `service_role` runtime isolation + `verify:bundle`, `004` Stage B privilege lockdown, opaque `auth_sessions` with Argon2id PIN hashes in `005`/`007`, server-authoritative UTC deadlines and idempotency in `003`/`020`, proxy-trust `none` default in `lib/studentAuthServer.ts`, and aggregate upload size guards on admin PDF ingestion), alongside **7 concrete gaps** remediated in Phase 5.3:

| Finding | Risk / Severity | Remediation Implemented |
| :--- | :--- | :--- |
| **GAP-53-01** | High | **Missing HTTP security headers & `X-Powered-By` suppression:** Updated `next.config.ts` with `poweredByHeader: false` and default headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Cross-Origin-Opener-Policy: same-origin`, `Content-Security-Policy` with `frame-ancestors 'none'`). |
| **GAP-53-02** | High | **KaTeX `trust` option omitted:** Hardened `components/exam/MathText.tsx` (`trust: false`, `maxExpand: 500`) on inline and display `katex.renderToString` calls to block `\href{javascript:...}` / HTML injection. |
| **GAP-53-03** | High | **Legacy `/api/submit-test` missing CSRF Origin & bounded JSON guards:** Enforced `assertSameOriginForCookieMutation(req)` and `readBoundedJsonBody(req)` (`413 Payload Too Large` across both `Content-Length` and chunked bodies) plus `Cache-Control: no-store`. |
| **GAP-53-04** | High | **Unredacted error logging & missing `Cache-Control: no-store` on auth/guardian/attempt routes:** Added `lib/safeLogging.ts` (`redactSensitiveLogText`, `sanitizeErrorForLog`) stripping Postgres URIs, cookies, bearer tokens, JWTs, `service_role` secrets, and PINs from `console.error` across `lib/adminHttpError.ts`, `lib/submissionHttpError.ts`, `lib/guardianHttpError.ts`, and `lib/studentAuthServer.ts`. Enforced bounded JSON parsing (`413`) and `Cache-Control: no-store` across student auth, guardian unlock, attempt lifecycle, and guardian OAuth/callback routes. |
| **GAP-53-05** | Medium | **Guardian OAuth/callback origin fallback & open redirect control chars:** Added control-character filtering in `sanitizeRedirectPath()` and `resolveCanonicalAppOrigin()` (`APP_ORIGIN` / `NEXT_PUBLIC_APP_URL` preference before `req.url`) in `lib/guardianAuthServer.ts`. |
| **GAP-53-06** | Medium | **Missing health/readiness probes & structured operational counters:** Added `GET /api/health` (non-secret liveness probe, `no-store`) and `GET /api/ready` (fail-closed `503` until Supabase/service-role/student-session config and bounded `1500ms` DB query succeed, `no-store`) plus `lib/operationalObservability.ts` tracking sanitized auth failures, rate limits, CSRF blocks, bounded payload rejections, `5xx` errors, and expiry-sync rejections. |
| **GAP-53-07** | Medium | **Missing multi-student PostgreSQL 16 RLS cross-isolation & logical restore drill:** Added `tests/db/test_phase5_3_rls_and_integrity.sql` (`SET LOCAL ROLE anon` + `authenticated` with distinct `request.jwt.claim.sub` student identities) and `scripts/verify-pg-recovery.sh` + `tests/db/test_phase5_3_recovery_drill.sh` executing real `pg_dump` -> `pg_restore` -> row/policy/trigger parity -> RLS re-verification in PG16 CI. |

---

## 2. STRIDE Threat Model Matrix

| STRIDE Category | Target Asset / Flow | Threat Scenario | Active Controls & Verification |
| :--- | :--- | :--- | :--- |
| **Spoofing** | Student PIN Login, Guardian Auth, Staff RBAC | Brute-force PIN guessing, cookie forgery, `x-forwarded-for` spoofing, spoofed OAuth `Host` header | Argon2id salted PIN hashes (`007`), per-IP + per-username rate limits + lockout, HMAC-SHA256 `ep-student-session` secret verification (`>= 32` chars), `EXAM_PORTAL_TRUSTED_PROXY_MODE=none` default, `resolveCanonicalAppOrigin()`, immediate session revocation on logout/PIN reset/consent withdrawal (`tests/security/phase53SecurityAndResilience.test.ts`). |
| **Tampering** | CBT Responses, Timers, Evaluations, AI Ingestion | Client clock extension, post-expiry answer overwrite, stale-tab overwrite, SQL/CSV formula injection, KaTeX XSS | Server-authoritative `started_at`/`expires_at` (`clock_timestamp()` after `FOR UPDATE`), `TIME_EXPIRED` ignores post-deadline answers and grades last synced snapshot only, `active_session_token` conflict checks, immutable `attempt_evaluations` & `bookmarked_questions` (`22023`), `MathText.tsx` `trust: false`, `admin_verify_extracted_classification_tx` four-eyes rules. |
| **Repudiation** | Admin Publishing, PIN Resets, Evaluation History | Unattributed content changes or secret leaks in error logs | Immutable `admin_audit_logs` & `account_recovery_events` (DB check blocking secret JSON keys + append-only triggers verified in PG16), sanitized structured logging via `lib/safeLogging.ts`. |
| **Information Disclosure** | `question_answer_keys`, Student Results, Service Keys | Pre-submit answer leakage, `service_role` in browser bundles, cross-student BOLA, cached auth responses | Column privileges (`004`) + Stage B RLS isolating `question_answer_keys` and student tables, `scripts/verify-bundle-security.mjs` (`verify:bundle`), `Cache-Control: no-store` on all auth/attempt/admin/health responses, PG16 multi-student RLS test (`test_phase5_3_rls_and_integrity.sql`). |
| **Denial of Service** | Submit/Auth/Ingestion Endpoints, Readiness Probe | Unbounded JSON body exhaustion, chunked stream overflow, hanging DB ping | `readBoundedJsonBody()` (`413` on `Content-Length` and streaming chunk accumulation), aggregate upload size/page caps on ingestion, `1500ms` bounded DB probe timeout on `/api/ready`. |
| **Elevation of Privilege** | Student vs. Guardian vs. Staff Capabilities | Student calling admin routes, guardian submitting student attempt, `authenticated` executing privileged RPCs | Explicit route-level `authenticateStudentRequest` / `authenticateGuardianRequest` / `authenticateAdminRequest` RBAC, `SECURITY INVOKER` + `service_role`-only RPC grants verified via `pg_proc` metadata tests in PG16. |

---

## 3. Verification Matrix

| Verification Layer | Suite / Script | Scope Verified |
| :--- | :--- | :--- |
| **Static & Bundle Security** | `npm run typecheck`, `npm run lint`, `npm run build`, `npm run verify:bundle` | Strict TypeScript, ESLint, Next.js client bundle isolation (`0` `service_role` / `correct_option` client reachability). |
| **Security & Auth Unit Tests** | `npx vitest run tests/security/` (`25` tests) | Security headers, `MathText` XSS neutralization (`trust: false`), log secret redaction, bounded JSON `413` (incl. chunked streams), legacy `/api/submit-test` CSRF + `no-store`, `/api/health` & fail-closed `/api/ready`, proxy IP spoofing rejection, session logout/PIN-reset replay rejection, cross-student BOLA, canonical redirect origin. |
| **Resilience & CBT Integration** | `npm run test:run`, `npm run test:load:smoke`, `cd ingestion && .venv/bin/pytest -v` | Full domain/application unit & integration suites, 100-student in-process route simulation (`0` lost acked answers, deterministic `TIME_EXPIRED`), Python worker validators & lease cancellation (`27` tests). |
| **PostgreSQL 16 Security & Recovery** | `scripts/ci-postgres-integration.sh` | All migrations `001..024` + rollback guards + `tests/db/test_phase5_3_rls_and_integrity.sql` (multi-student RLS & immutability) + `tests/db/test_phase5_3_recovery_drill.sh` (`pg_dump`/`pg_restore` parity & restored RLS check). |
| **Browser Security & A11y (Chromium)** | `npx playwright test e2e/phase5-3-security-cbt.spec.ts` | Live Next.js HTTP response headers, `/api/health` & `/api/ready`, cross-origin `POST /api/submit-test` `403`, auth fail-closed `401/503`, Chromium XSS immunity, open-redirect resistance, `axe-core` WCAG 2.1 AA (`0` violations). |

---

## 4. Open Decisions & Blocking Gates for Closed Pilot / Public Launch

All existing architectural, testing, operational, and legal decisions remain **Open** and explicitly documented:

| ID | Decision / Gate | Status | Notes |
| :--- | :--- | :---: | :--- |
| **OD-ARCH-01** | Cloud Hosting & WAF/Ingress Selection (`ADR-008`) | **Open** | Managed ingress hop count required before enabling `EXAM_PORTAL_TRUSTED_PROXY_MODE=xff_rightmost`. |
| **OD-TEST-01** | Formal Load Tooling Selection (`k6`) | **Open** | Harness ready (`load-tests/k6/cbt-load-test.js`); formal tool sign-off pending. |
| **OD-TEST-02** | Dedicated Staging Supabase Validation (`100`/`500` VUs) | **Open / BLOCKED** | Infrastructure capacity under live 100/500 concurrent users remains `UNMEASURED` until `approvedStagingTargets` and staging environment exist. |
| **OD-PRD-01** | DPDP Child-Privacy Legal Review & Guardian Consent SLA | **Open / BLOCKED** | Legal compliance sign-off, privacy policy publication, and verifiable age/consent operations must close before any real minor (ages 10–14) joins a pilot. |
| **OD-OPS-01** | Managed Cloud PITR Backup Drill & External Alerting Sink | **Open / BLOCKED** | PG16 logical dump/restore is verified in CI, while **managed cloud PITR RPO/RTO recovery on staging/production Supabase remains `BLOCKED` / `UNMEASURED`**. External OpenTelemetry / PagerDuty export sink must be provisioned once hosting (`OD-ARCH-01`) is selected. |
| **OD-SEC-01** | Provider-Independent Student Identity & Shared Family Device UX | **Open (Engineering Implemented)** | Core server auth/session model implemented; formal operational policy sign-off tracked pre-launch. |

---

## 5. Readiness Verdict

- **Engineering Validation Status:** **PASSED** across Next.js HTTP/API security hardening, XSS/CSRF/header controls, secret-redacted logging, `/api/health` & `/api/ready`, multi-student PostgreSQL 16 RLS isolation, logical dump/restore verification, Chromium E2E security checks, and CI pipelines.
- **Managed Cloud PITR / Disaster Recovery Status:** **`BLOCKED` / `UNMEASURED`** (no provisioned cloud Supabase staging/production target exists yet; see `docs/BACKUP_RECOVERY_RUNBOOK.md`).
- **Closed Student Pilot Authorization:** **`NOT APPROVED`** — Do **not** onboard real students (ages 10–14) or run live exams until `OD-ARCH-01`, `OD-TEST-02` (500-user staging run), `OD-OPS-01` (cloud PITR drill + external telemetry), `OD-PRD-01` (DPDP legal/parental consent gate), and Phase 4 content exit gates are completed and signed off.
