# Phase 5.1 — Performance Baseline & Load-Testing Readiness Report

**Status:** Readiness Assessment & Harness Implemented (Staging 100/500 Execution Pending Open Decisions)  
**Baseline Commit (`main`):** `b4f9d2cb2fae0d39b467e62bdac45f31f164e1d8` (PR #41 merged; Post-Merge Regression Run [#49233242181](https://github.com/phaniranjan/exam-portal/actions/runs/49233242181) succeeded)  
**Feature Branch:** `feat/phase5-1-load-testing-readiness`  

---

## 1. Implementation Status Separation

To avoid conflating unverified design targets with verified measurements, this report strictly separates states:

- **`[Implemented]`:** Modular Next.js App Router backend (`app/api/**`), opaque student session authentication (`lib/studentAuthServer.ts`), transactional attempt/practice/analytics RPCs (migrations `001`–`022`), Python ingestion worker (`/ingestion`), Phase 5.1 TypeScript load readiness library (`load-tests/lib/`), `k6` script (`load-tests/k6/cbt-load-test.js`), read-only PG telemetry probes (`load-tests/sql/pg_telemetry_probes.sql`), bounded preflight CLI (`scripts/run-load-smoke.mjs`), manual non-production workflow (`.github/workflows/load-test-manual.yml`), and deterministic concurrent route simulation (`tests/load/loadReadiness.test.ts`, `tests/integration/loadHarnessSimulation.test.ts`).
- **`[Measured]`:** In-process Next.js route-handler concurrency runs (25-student smoke and 100-student `baseline_100` simulation over stateful concurrency-locked in-memory repositories), compressed public question bundle byte count, and existing CI unit/security/PG16 schema checks.
- **`[Pending]`:** Provisioned non-production staging environment (`OD-ARCH-01`, `OD-TEST-02`), approved load runner (`OD-TEST-01`), live HTTP + PgBouncer + PostgreSQL 16 execution of Profile 1 (`100` VUs) and Profile 2 (`500` VUs MVP acceptance), Playwright navigation timing (`p95 < 200 ms`), and background `TIME_EXPIRED` expiry sweep worker (`OD-ARCH-02`).
- **`[Proposed]`:** Hosting/pooling, tooling, and bottleneck investigation recommendations below (no open ADRs closed unilaterally; no premature schema indexes or transaction rewrites introduced).

---

## 2. Documented Target Architecture vs. Current Repository Reality

Inspection of `app/api/**`, `lib/**`, `src/**`, and `supabase/migrations/001`–`022` identified five factual differences between draft documentation and current implementation that load scenarios must respect:

1. **No Separate `GET /api/papers/[id]` or `GET /api/attempts/[id]` Endpoint:**
   - Currently, `/test/[paperId]` (`app/test/[paperId]/page.tsx`) and `/practice/[paperId]` (`app/practice/[paperId]/page.tsx`) load public question bundles via Next.js App Router SSR (`getTestPaperBySlug` in `lib/examService.ts`), while `POST /api/attempts` creates/resumes attempts and returns `attemptId`, `questionOrder`, `questionOptionOrders`, `responses`, `paletteStatus`, `expiresAt`, `activeSessionToken`, and `lastSyncVersion`.
   - Future native mobile clients (`ADR-010`) will require a dedicated key-safe API read route if not embedded in start payloads.
2. **Response Sync Uses `(sessionToken, expectedSyncVersion)` on `user_attempts.responses`:**
   - `PATCH /api/attempts/[attemptId]/sync` (`sync_attempt_responses_tx` in migration `003`) acquires `FOR UPDATE` on `user_attempts`, validates `clock_timestamp() < expires_at`, `active_session_token`, and `last_sync_version = expectedSyncVersion`, and replaces `responses` + `palette_status` JSONB. No normalized `attempt_responses` table or separate `sync_idempotency_key` exists (`OD-DB-02` remains Open).
   - Client delta tracking (`load-tests/lib/scenarios.ts`) still sends changed-only triggers (skipping no-op sync waves) and handles optimistic version recovery / `409` conflicts cleanly.
3. **Practice Sessions Are Fully Isolated:**
   - `POST /api/student/practice-sessions`, `GET /api/student/practice-sessions/[sessionId]`, `PATCH /api/student/practice-sessions/[sessionId]/sync`, and `POST /api/student/practice-sessions/[sessionId]/submit` operate independently on `student_practice_sessions` and `student_practice_session_items` (migration `020`), separate from `user_attempts` and `attempt_evaluations`.
4. **No Background `TIME_EXPIRED` Sweep Worker Yet (`ADR-007` / `FR-012`):**
   - `TIME_EXPIRED` auto-finalization executes authoritatively inside PostgreSQL when triggered by `POST /api/attempts/[attemptId]/submit`, `start_or_resume_attempt_tx`, or practice-session submit/start after `expires_at`, using the last server-acknowledged answers with zero grace period. No standing daemon/cron sweep for unattended expired attempts exists yet (`OD-ARCH-02`).
5. **Same-Origin CSRF Enforcement on Cookie Mutations (`lib/authServer.ts`):**
   - `POST /api/auth/student/login` (`requireOriginHeader: true`) and all attempt/practice mutation routes require matching `Origin` (or `Referer`) against `APP_ORIGIN` / `NEXT_PUBLIC_APP_URL` / `CSRF_TRUSTED_ORIGINS` (plus local dev origins outside production) and reject `Sec-Fetch-Site: cross-site` or `Origin: null`. Load-test scripts must supply matching same-origin headers.

---

## 3. Open Decisions & Readiness Recommendations (Prerequisites for 500-User Gate)

Per Section 1 and Section 3 of the Phase 5.1 charter, no unresolved ADR is closed without explicit maintainer approval:

### A. `OD-ARCH-01` / `ADR-008` — Cloud Provider, Pooling & Worker Hosting `[Open]`
- **Evaluation:**
  - *Next.js Application Hosting:* Managed Serverless (e.g., Vercel) simplifies preview deployments and CDN edge caching, but short-lived lambda instances risk cold-start tail latency (`@node-rs/argon2` native module initialization) and burst connection spikes during 500-student start/submit waves unless paired with external connection pooling. Containerized Next.js (Google Cloud Run / AWS ECS / Fly.io with tuned worker concurrency and persistent keep-alive HTTP agents) gives deterministic memory headroom for Argon2id logins and smooth connection reuse.
  - *PostgreSQL & Pooling:* All Next.js student routes currently call `@supabase/supabase-js` over PostgREST/HTTPS (which routes through Supabase's Supavisor / PgBouncer pooler) rather than direct TCP `pg` sockets. Under 500 concurrent users (~35 sync req/s steady, up to ~500 req/s during login/start/submit bursts), transaction-mode pooling + tuned statement/lock timeouts (`SET LOCAL statement_timeout`, already present on migrations) are critical.
  - *Object Storage, CDN/WAF & Background Workers:* Keep immutable `test_paper_versions` media and public diagrams cacheable at CDN/WAF with rate limiting, private buckets for PDFs, and an isolated compute container/service for Python ingestion workers + future `TIME_EXPIRED` sweeps (`OD-ARCH-02`).
- **Recommendation:** Select **Containerized Next.js behind CDN/WAF + Managed PostgreSQL with transaction-mode connection pooling (Supabase initial candidate)** over unpooled serverless functions for predictable 500-user CBT burst behavior and ~19 MiB/op Argon2id memory headroom. Requires explicit approval before staging provisioning.

### B. `OD-TEST-01` — Load-Testing Framework (`k6` vs. `Locust`) `[Open]`
- **Evaluation:**
  - **`k6` (Recommended):** Compiled Go engine schedules 500–5,000+ concurrent VUs with minimal client CPU overhead; first-class `ramping-vus` / `constant-vus` executors, per-scenario `Trend`/`Counter` metrics, built-in `p(95)`/`p(99)` threshold checks, JSON summary export (`handleSummary`), and JavaScript ESM modules aligned with our TypeScript domain/DTO team skillset.
  - **`Locust`:** Python coroutine/process runner fits Python teams nicely, but scaling beyond 500–2,000 VUs requires distributed worker processes due to Python GIL/single-core limits, requires translating JS/TS API payloads/helpers into Python separately from Next.js, and adds heavier worker orchestration in CI. (Keep Python dedicated to `/ingestion` async workers.)
- **Recommendation:** Adopt **`k6`** as the primary HTTP concurrency runner (implemented in [load-tests/k6/cbt-load-test.js](file:///wsl.localhost/Ubuntu-26.04/home/phaniranjan/projects/exam-portal/load-tests/k6/cbt-load-test.js)), paired with Playwright for client-side in-test navigation DOM timing (`p95 < 200 ms`).

### C. `OD-TEST-02` — Staging Supabase Strategy `[Open]`
- **Evaluation:**
  - *Ephemeral Local Supabase / PG16 in CI:* Zero recurring cloud cost, completely deterministic, fast teardown (`ROLLBACK`/ephemeral container), ideal for RLS/migration verification and small bounded (`10`-VU) smoke checks. However, loopback Docker cannot reproduce real WAN TLS/CDN/PostgREST/PgBouncer queuing or staging CPU/IOPS limits at 500 VUs.
  - *Dedicated Staging Supabase Project:* Reproduces realistic PostgREST -> Supavisor pooler saturation, `pg_stat_statements` plans, and real network RTT required for valid 100-user baseline and 500-user acceptance runs, while isolating test fixtures cleanly from production data/credentials.
- **Recommendation:** **Hybrid strategy** — keep ephemeral PG16 in PR/nightly CI and provision a **dedicated non-production Staging Supabase project** strictly seeded with synthetic `load_s_*` / `d5100000-...` records for Profile 1 (`100` VUs) and Profile 2 (`500` VUs). Never target production or use real student PII.

### D. Prerequisites Blocking a Valid 500-User Acceptance Gate
1. Maintainer approval of **`OD-ARCH-01` / `ADR-008`** and provisioning of the staging Next.js target + PostgreSQL/Supavisor pool size.
2. Maintainer approval of **`OD-TEST-01`** (`k6`) and installation of the `k6` runner in CI/staging environment.
3. Maintainer approval of **`OD-TEST-02`** and provisioning of an isolated non-production staging Supabase instance with `pg_stat_statements` enabled.
4. Explicit decision on school-lab shared-NAT IP login rate limits (`StudentAuthService` `perIp: 20 / 60s` discovered below) and `OD-ARCH-02` expiry sweep worker prior to closed pilot / MVP launch (`OD-PRD-01` remains public launch blocker).

---

## 4. Documented CBT Load Scenarios & Synthetic Data Strategy

- **Profiles (`load-tests/lib/profiles.ts`, matching `docs/TEST_STRATEGY.md` with strict total-VU budgets):**
  - `smoke`: `10` total VUs (`8` CBT + `2` disjoint Practice).
  - `baseline_100`: `100` total VUs (`90` CBT + `10` disjoint Practice).
  - `mvp_acceptance_500`: `500` total VUs (`450` CBT + `50` disjoint Practice — prepared, **not yet run against live staging**).
  - `growth_2000` (`2,000` VUs) & `expansion_5000` (`5,000` VUs): Retained strictly as Phase 9 metadata (`scopeStatus: 'future_phase_9'`).
- **Scenarios (`load-tests/lib/scenarios.ts`, `load-tests/k6/cbt-load-test.js`):**
  - **A. Dashboard & Discovery:** `POST /api/auth/student/login` -> `GET /api/student/dashboard` -> `GET /api/student/mocks?targetClass=6`.
  - **B. Simultaneous Attempt Starts & Ordering Checks:** Parallel `http.batch` double-start probe on designated VUs + `POST /api/attempts` validation asserting unique active attempt per `(user, paper)`, non-empty unique `questionOrder`, and `questionOptionOrders`.
  - **C. Response Sync Cadence (`10–15s`) & Strict Durability Counters:** Changed-only dirty tracking calling `PATCH /api/attempts/[id]/sync` with `{ sessionToken, expectedSyncVersion, responses, paletteStatus }`, verifying HTTP `200` JSON body (`attemptId` + `lastSyncVersion === expected + 1`) and reporting `sync_requests_total`, `sync_acknowledged_total`, `sync_conflicts_total`, `sync_rejections_total`, `sync_retries_total`, `unacknowledged_sync_requests`, and `acknowledged_response_loss` distinctly.
  - **D. Submission & Expiry Burst:** Concurrent `http.batch` duplicate `POST /api/attempts/[id]/submit` with `Idempotency-Key` + mandatory post-submit durability verification requiring a non-empty `answerKey` array (missing/malformed evidence fails the check and increments `acknowledged_response_loss`). HTTP replay equality (`http_duplicate_submit_mismatch`) is tracked separately from the PostgreSQL evaluation uniqueness invariant (`dbDuplicateEvaluationInvariant: 'REQUIRES_SQL_POST_CHECK'` via `load-tests/sql/pg_telemetry_probes.sql` Section 6). Live k6 expiry testing (`TIME_EXPIRED`) only runs when `LOAD_EXPIRY_PAPER_ID` + `LOAD_EXPIRY_WAIT_SECONDS` are explicitly configured; otherwise live expiry is reported as `UNMEASURED` (covered in-process + PG16 `migration_003` tests).
  - **E. Practice-Session Isolation:** Disjoint cohort (`cbtVus+1 .. totalVus`) executing `POST /api/student/practice-sessions` -> `PATCH .../sync` (verifying `200` + incremented `lastSyncVersion`) -> `POST .../submit`, isolated from `user_attempts` / `attempt_evaluations`.
- **Network Modes & Forwarding Security Boundary:**
  - `shared_nat_school` (default): sends **zero** `X-Forwarded-For` headers to reproduce shared school-lab/ingress behavior truthfully.
  - `distributed_clients`: sends simulated household IPs only with explicit non-production opt-in behind proxy testing; client-supplied forwarding headers must never bypass production IP rate limits.
- **Run-Scoped Synthetic Data & Target Allowlist (`load-tests/lib/fixtures.ts`, `load-tests/config/approved-targets.json`):**
  - Every run derives a unique 6-hex SHA-256 namespace prefix (`d5<6hex>`) for UUIDs (`examId`, `paperId`, `passageId`, `questionId`, `subjectId`, `sectionId`, `studentId`, `guardianId`), scoped exam slug (`load-<runId>-<exam>`), and `load_s_<runId>_*` usernames; `buildSyntheticSeedSql` prepends a fail-closed `DO $$` collision preflight (raising `P0409` on any pre-existing exam/paper/profile/credential row, with zero `ON CONFLICT DO NOTHING`), and `buildSyntheticCleanupSql(manifest)` verifies run ownership in SQL before deleting strictly by manifest IDs (`test_papers` and `exams` included).
  - `assertNonProductionTarget()` (shared by TS, Node CLI, k6 `open('../config/approved-targets.json')`, and GitHub Actions) restricts `local`/`ci_ephemeral` to approved loopback origins and `staging` to explicitly reviewed entries in `approvedStagingTargets` (`[]` until `OD-TEST-02` provisions a dedicated staging host), never trusting arbitrary custom domains or operator labels alone. `assertLoadArtifactSafe()` rejects/redacts PINs, session cookies, tokens, service-role keys, and answer keys.

---

## 5. Measured Baseline Results & Environment Limitations

### Measured In-Process Next.js Route Simulation (`baseline_100` & `smoke`, Local WSL Node v20.20.2)
Executed via `tests/integration/loadHarnessSimulation.test.ts` invoking real Next.js Route Handlers (`login`, `dashboard`, `mocks`, `attempts`, `sync`, `submit`, `practice-sessions*`) backed by mutex-guarded stateful in-memory repositories (`load-tests/lib/inProcessWorld.ts`).

- **Environment Limitation (Critical):** Local WSL lacks `k6`, Docker Postgres daemon, and Chromium shared libraries (`libnspr4.so`). Therefore, these measurements capture **real Next.js Route Handler parsing, CSRF checks, HMAC session token validation, Argon2id PIN verification, domain logic, and JSON DTO serialization**, **NOT** TCP/HTTP socket overhead, Supavisor/PgBouncer pooling, PostgreSQL 16 disk IOPS, or browser DOM navigation timing. **Profile 2 (`500` VUs) acceptance gate has NOT been executed.**

| Metric (`docs/TEST_STRATEGY.md` MVP Target) | Target | 100-Student In-Process Simulation (`90` CBT + `10` Practice) | Status |
| :--- | :--- | :--- | :--- |
| **Dashboard API Latency** (`dashboard` + `mocks`, `n=180`) | `p95 < 500 ms` | `p50=0.29 ms`, `p90=1.63 ms`, `p95=1.78 ms`, `p99=2.28 ms`, `max=3.77 ms` *(in-process port)* | **PASS *(in-process only)*** |
| **First Question / Attempt Start Latency** (`n=90`) | `p95 < 2000 ms` | `p50=0.69 ms`, `p90=2.12 ms`, `p95=2.88 ms`, `p99=14.77 ms`, `max=14.77 ms` *(in-process port)* | **PASS *(in-process only)*** |
| **Attempt Sync Latency** (`n=270`) | Diagnostic | `p50=0.34 ms`, `p90=1.71 ms`, `p95=2.27 ms`, `p99=2.80 ms`, `max=4.32 ms` | Measured *(in-process)* |
| **Attempt Submit Burst Latency** (`n=113`) | Diagnostic | `p50=0.88 ms`, `p90=4.48 ms`, `p95=5.31 ms`, `p99=6.05 ms`, `max=10.52 ms` | Measured *(in-process)* |
| **Practice Session Lifecycle** (`n=30`) | Diagnostic | `p50=0.42 ms`, `p90=0.90 ms`, `p95=1.05 ms`, `p99=1.44 ms`, `max=1.44 ms` | Measured *(in-process)* |
| **In-Test Question Navigation** | `p95 < 200 ms` | `0` samples (requires Playwright browser timing) | **`UNMEASURED`** |
| **Compressed Question Payload (excl. media)** | `< 1 MB` (`1,048,576` B) | `1,824` bytes gzip (50-question synthetic Class 6 bundle) | **PASS** |
| **Sync Durability (`acknowledgedResponseLoss`, `unacknowledged`)** | `0` loss, `0` unacked | `syncRequests=270`, `acked=270`, `loss=0`, `unacknowledged=0` (`18` `TIME_EXPIRED`, `18` `409` conflicts) | **PASS** |
| **Duplicate Evaluations / Scores** | `0` | `0` (verified across `23` concurrent idempotent submit retries) | **PASS** |
| **Overall Report Classification** | — | `PARTIAL_UNMEASURED` | Honest / Incomplete |

Additionally verified in `shared_nat_school` mode (`25` students behind `1` loopback IP with zero spoofed `X-Forwarded-For` headers): students `1..20` logged in (`200`) and students `21..25` tripped `429 RateLimitExceededError` as expected.

---

## 6. Database & Connection-Pool Measurement Plan (`load-tests/sql/pg_telemetry_probes.sql`)

When the staging PostgreSQL / Supabase target runs `baseline_100` and `mvp_acceptance_500`, collect snapshots before, during burst windows, and post-cooldown using [pg_telemetry_probes.sql](file:///wsl.localhost/Ubuntu-26.04/home/phaniranjan/projects/exam-portal/load-tests/sql/pg_telemetry_probes.sql):
1. **`pg_stat_activity`:** Active/idle-in-transaction counts, `max_xact_seconds`, wait event distribution (`Lock:transactionid`, `Lock:tuple`, `ClientRead`).
2. **`pg_locks`:** Blocked vs. blocking PIDs on `auth_sessions`, `user_attempts`, `test_papers`, and `student_practice_sessions`.
3. **`pg_stat_user_tables`:** Ratio of `idx_scan` vs. `seq_scan`, live vs. `n_dead_tup` growth during 15s sync waves and session validation updates.
4. **`pg_stat_database` & `pg_stat_statements`:** Commit/rollback counts, deadlocks, and p95/mean RPC duration for `validate_student_session_by_hash_tx`, `start_or_resume_attempt_tx`, `sync_attempt_responses_tx`, `finalize_attempt_submission_and_evaluation_tx`.

---

## 7. Evidence-Based Bottleneck Findings & Recommendations (From Code & Simulation)

1. **Per-IP Student Login Rate Limit Trips on Shared NAT & Forwarding-Header Security Boundary (`[Fixed: SEC-FWD-IP-01]`):**
   - *Evidence & Remediation:* Under `shared_nat_school` mode with zero forwarding headers, students `21..25` fail `POST /api/auth/student/login` with HTTP `429` (`DEFAULT_RATE_LIMIT_POLICY.perIp = 20 attempts / 60s`). `SEC-FWD-IP-01` is resolved in `lib/studentAuthServer.ts`: `extractClientIp()` fails closed to `'direct-unverified'` by default (`EXAM_PORTAL_TRUSTED_PROXY_MODE=none`), validates IP syntax via `node:net`, supports explicit edge-overwritten headers (`cloudflare`, `vercel`, `fly`) or strict right-most hop indexing (`xff_rightmost` with integer `EXAM_PORTAL_TRUSTED_PROXY_HOPS` `1..10`), and ignores spoofed left-most `X-Forwarded-For` values (`tests/security/forwardedIpSecurity.test.ts`).
   - *Ingress Topology & Trusted-Hop Contract (`xff_rightmost`):* Only enable `xff_rightmost` when the Next.js server cannot be reached directly from the public internet (firewall/network-isolated behind `N` trusted reverse proxies/LBs that each append one TCP peer IP to `X-Forwarded-For`), with `EXAM_PORTAL_TRUSTED_PROXY_HOPS = N`. Do **not** enable `xff_rightmost` in production until hosting ingress (`OD-ARCH-01`) is verified.
   - *Impact & Next Step:* School computer labs sharing one public IPv4 NAT with `>20` simultaneous student logins still hit `429` for `300s`; tune/whitelist school-pilot NAT thresholds cleanly prior to closed pilot while preserving trusted-proxy enforcement.
2. **Unconditional `UPDATE auth_sessions` + `FOR UPDATE` on Every Student Read (`007_student_auth_and_pin_rpcs.sql`):**
   - *Evidence:* `validate_student_session_by_hash_tx()` locks the `auth_sessions` row `FOR UPDATE` and writes `last_seen_at = v_db_now` on **every** authenticated `GET` and `PATCH` request (dashboard, mocks, results, sync, submit).
   - *Risk:* Converts read-heavy `/dashboard` and `/mocks` traffic into WAL writes + `n_dead_tup` churn and serializes concurrent tabs of the same student on the session row.
   - *Recommendation:* Measure lock waits and `n_tup_upd` on `auth_sessions` during the staging 100-user run; if hot, throttle `last_seen_at` writes (e.g., update only if stale by `>= 60s`) via a targeted migration PR with PG16 regression tests.
3. **Concurrent Argon2id Login Memory Burst (`src/infrastructure/auth/pinHasher.ts`):**
   - *Evidence:* Each `@node-rs/argon2` verification allocates `memoryCost: 19456` KiB (~19 MiB). A simultaneous 500-user login spike requires high container RAM or admission concurrency limits.
   - *Recommendation:* Stagger login waves or bound concurrent Argon2id verifications and verify RSS memory under Profile 1 (`100` VUs) before attempting Profile 2 (`500` VUs).
4. **Sequential Pre-Lock DB Calls on Attempt Start & Submission (`src/infrastructure/supabase/attemptSubmissionRepository.ts`):**
   - *Evidence:* Every route call creates fresh `createPrivilegedServiceRoleClient` instances (`validateStudentSessionByHashTx` + domain repo). `start_or_resume_attempt_tx` triggers secondary `hydrateAttemptTxResult` queries, and `submitAndEvaluateAttempt` fetches `listPaperQuestionsWithCurrentAnswerKeys` prior to acquiring `user_attempts FOR UPDATE`.
   - *Recommendation:* Profile RPC fan-out latency with `pg_stat_statements` during staging `baseline_100` before optimizing.
5. **Missing Standing `TIME_EXPIRED` Sweep Worker (`OD-ARCH-02`):**
   - *Evidence:* Abandoned expired `IN_PROGRESS` attempts only finalize when touched by a student request (`submit` / `start`).
   - *Recommendation:* Implement the background expiry sweep worker in its own Phase 5 / post-5.1 increment after `OD-ARCH-02` is decided.

---

## 8. Recommended Next Increment

1. **Decision Sign-Offs:** Approve `OD-TEST-01` (`k6`), `OD-TEST-02` (dedicated non-prod staging Supabase + hybrid CI), and `OD-ARCH-01` (hosting & PgBouncer pooling target).
2. **Phase 5.2 — Live Staging Baseline (`100` VUs) & Bottleneck Verification:** Run `k6` (`baseline_100`) + `pg_telemetry_probes.sql` + Playwright navigation timing (`p95 < 200 ms`) against the provisioned staging environment, capture real PostgreSQL bottleneck measurements, and address shared-NAT `429` + `TIME_EXPIRED` sweep worker prior to executing the **500-user MVP acceptance gate**.
