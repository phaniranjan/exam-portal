# Operational Observability & Security Incident Runbook — Exam Portal

**Owner:** Platform / Engineering On-Call  
**Related Modules:** `app/api/health/route.ts`, `app/api/ready/route.ts`, `lib/operationalObservability.ts`, `lib/safeLogging.ts`  
**Open Decision:** `OD-OPS-01` (External log/metrics collector integration once `OD-ARCH-01` hosting is selected)

---

## 1. Health & Readiness Endpoints

| Endpoint | Purpose | Success Response | Failure Response | Secret Safety |
| :--- | :--- | :--- | :--- | :--- |
| `GET /api/health` | Process liveness probe for load balancers / container orchestrators | `200 OK` (`Cache-Control: no-store`), `{ status: "ok", service: "exam-portal", timestamp }` | `5xx` only on process failure | Zero DB queries, zero secrets/env values |
| `GET /api/ready` | Fail-closed dependency readiness probe | `200 OK` (`Cache-Control: no-store`), `{ status: "ready", checks: { supabaseConfigured, serviceRoleConfigured, studentSessionConfigured, databaseReachable } }` | `503 Service Unavailable` (`Cache-Control: no-store`) when any boolean is `false` or DB ping exceeds `1500ms` | Booleans only; never returns DB hosts, URLs, keys, or stack traces |

---

## 2. Structured Operational Telemetry (`lib/operationalObservability.ts`)

Bounded in-process counters and structured security events (with `redactSensitiveLogText()` applied before emission):

| Counter / Event | Trigger | Triage Threshold (Pilot / Production) |
| :--- | :--- | :--- |
| `auth_failure` | Failed student PIN login, invalid/revoked session, failed admin RBAC check | Sustained spike `> 20/min` per IP or targeted username -> inspect brute-force / credential stuffing |
| `rate_limit_hit` | `429` returned by student auth / guardian / attempt limiters | Correlate with `EXAM_PORTAL_TRUSTED_PROXY_MODE`; confirm legitimate shared school NAT vs abuse |
| `csrf_rejected` | `403` from `assertSameOriginForCookieMutation()` | Unexpected origin on mutation endpoints; verify ingress host headers / browser bug |
| `payload_too_large` | `413` from `readBoundedJsonBody()` or ingestion aggregate upload caps | Potential JSON flood or oversized ingestion batch |
| `sync_conflict_or_expiry` | Attempt sync rejected with `409` (tab takeover) or `TIME_EXPIRED` | Spike during healthy exam window signals client connectivity drops or NTP/server drift |
| `server_error` | Unhandled `500`/`503` mapped by HTTP error handlers | **Page immediately** if > 1% of `/api/attempts/*` requests or `/api/ready` flips `503` |

### Log Hygiene Enforcement
- All error formatting in `lib/adminHttpError.ts`, `lib/submissionHttpError.ts`, `lib/guardianHttpError.ts`, and `lib/studentAuthServer.ts` delegates through `sanitizeErrorForLog(err)`.
- **Forbidden in logs:** `ep-student-session` / `ep-guardian-*` cookie values, `SUPABASE_SERVICE_ROLE_KEY`, PostgreSQL connection URIs with credentials, bearer/JWT tokens, student PINs, and `correct_option` answer keys.

---

## 3. Incident Response Playbooks

### A. Suspected Answer-Key or Bundle Secret Exposure
1. Confirm scope via `npm run verify:bundle` and inspect public/student API responses for `correct_option` or secret keys.
2. Rotate compromised `SUPABASE_SERVICE_ROLE_KEY` and/or `STUDENT_SESSION_SECRET` immediately in Secret Manager.
3. Audit `question_answer_keys` access and review `admin_audit_logs` for unauthorized mutations.
4. Keep student-facing endpoints fail-closed until redeployed with rotated secrets and verified clean build artifacts.

### B. Brute-Force PIN Attack or Compromised Student Session
1. Confirm `auth_failure` and `rate_limit_hit` telemetry; verify `EXAM_PORTAL_TRUSTED_PROXY_MODE` matches verified ingress hops (`OD-ARCH-01`).
2. Do **not** relax lockout thresholds or rate limits under attack.
3. For compromised child accounts, guardian triggers PIN reset (`set_student_credentials_tx`) or consent withdrawal (`withdraw_guardian_consent_tx`), immediately invalidating active `auth_sessions` in PostgreSQL without altering attempt deadlines.

### C. Database Latency / `/api/ready` Flipping `503` During Active Exam
1. Inspect active locks/connections (`load-tests/sql/pg_telemetry_probes.sql`) and DB CPU/IOPS in cloud console.
2. Client CBT `useCBT.ts` buffers responses safely in `localStorage` and retries idempotently; do **not** bypass `now >= expires_at` server deadlines.
3. Restore DB connectivity or execute pool scaling; `/api/ready` returns `200` automatically once `SELECT id FROM exams LIMIT 1` succeeds within `1500ms`.
