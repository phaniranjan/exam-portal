# Test Strategy & Quality Assurance — Exam Portal

**Version:** 1.0  
**Status:** Draft for Review  
**Methodology:** Test-Driven Development (TDD) for Domain & Assessment Logic

---

## 1. Testing Philosophy & TDD Workflow

Every domain and application change follows strict **Red → Green → Refactor** TDD (`TEST-001`):
1. Define measurable acceptance criteria from `PRD` / `SECURITY` requirements.
2. Write failing unit or integration tests first.
3. Implement the minimal code required to pass.
4. Run targeted tests, full regression suite, TypeScript strict check (`tsc --noEmit`), ESLint, and production build (`next build`).

### Current Baseline Gap
`package.json` currently defines only `dev`, `build`, `start`, and `lint` — no test runner (`vitest`, `playwright`, `pytest`) or `.github/workflows/` CI pipeline is installed yet. Establishing the test harness and CI gate is a Phase 1 deliverable.

---

## 2. Test Pyramid & Scope

### 2.1 Unit Tests (`Vitest` — Fast, Isolated)
- **Assessment Domain:** Single-choice, multiple-choice, and future question-type evaluators; positive/negative marking; `0` score floor; partial/zero max marks guards; section/topic breakdown calculations.
- **Attempt Lifecycle Domain:** State transitions (`CREATED -> IN_PROGRESS -> EXPIRED / SUBMITTED -> EVALUATED`), deadline calculations, zero-grace-period rejection/auto-expiry, session token conflict checks.
- **Sync & Validation:** Debounced diff batching, version ordering, idempotency key handling, Zod/JSON schema validation, `MathText` KaTeX parsing safety (`trust: false`).

### 2.2 API & Integration Tests (`Vitest` + Local/Test Supabase)
- `POST /api/attempts`: Creates attempt with server-computed `expires_at`; blocks unauthenticated callers; handles resume/tab takeover (`409`).
- `PATCH /api/attempts/[id]/sync`: Persists changed responses with acknowledgement; rejects expired attempts and stale session tokens.
- `POST /api/attempts/[id]/submit`: Transactionally scores against `question_answer_keys`; verifies repeated calls with same `idempotencyKey` return identical `200` result without double insertion.
- `GET /api/papers/[id]` & `GET /api/results/[attemptId]`: Verifies `correct_option` and `explanation` are **never** present prior to evaluation and **only** visible to the owning student afterward.

### 2.3 Database & RLS Verification Tests
- Execute queries directly with `anon` and `authenticated` (Student A vs. Student B) JWTs against PostgreSQL:
  - Student A cannot `SELECT`, `INSERT`, or `UPDATE` Student B's `user_attempts`, `attempt_responses`, or `attempt_results`.
  - Neither `anon` nor `authenticated` student roles can `SELECT` from `question_answer_keys` or unpublished `test_paper_versions`.
  - Four-eyes SQL `CHECK` constraint rejects `test_paper_versions` where `prepared_by = approved_by`.

### 2.4 Python Worker Tests (`pytest` under `ingestion/tests/`)
- PDF rasterization (`pdf2image`) handling multi-page inputs, corrupted PDFs, and memory bounds.
- Mocked Gemini responses tested against strict Pydantic/JSON schemas (malformed JSON, missing options, invalid LaTeX, duplicate question numbers).
- Diagram bounding-box cropping accuracy and failure retry/dead-letter queue behavior.

### 2.5 End-to-End Tests (`Playwright`)
- Critical student journeys:
  1. Sign in → Dashboard → Filter AISSEE Class 6 → Start exam.
  2. Answer math (KaTeX), diagram, and passage questions; mark for review; clear response; navigate via Question Palette.
  3. **Browser refresh & offline recovery:** Disconnect network, select answers (verify UI shows "Pending sync" rather than "Saved"), reconnect, reload page, verify synced answers and server deadline restore intact.
  4. **Multi-tab conflict:** Open same attempt in Tab 2, verify conflict notice prevents silent data loss.
  5. **Timer expiry:** Fast-forward/wait for deadline expiry → automatic submission → persistent `/results/[attemptId]` view.
- Admin journey: Upload PDF → inspect extracted draft → edit question → verify self-approval is blocked → approve as second reviewer → verify visible on student `/dashboard`.

---

## 3. Non-Functional, Performance & Security Test Targets

### 3.1 Quantitative Performance & Availability SLOs
| Metric | Initial Target (MVP 1.0) | Validation Method |
| :--- | :--- | :--- |
| **Dashboard API Latency** | `p95 < 500 ms` | k6 / Artillery load test |
| **First Question Availability** | `p95 < 2 s` | k6 + Playwright Web Vitals |
| **In-Test Question Navigation** | `p95 < 200 ms` (local payload loaded) | Playwright timing assertion |
| **Question Payload Size** | `< 1 MB` compressed (excluding media) | Automated API payload size check |
| **Monthly Availability** | `99.9%` | Synthetic uptime probes |
| **Scheduled Exam Availability** | `99.95%` | Synthetic probes + multi-instance health |
| **Sync Durability** | `0` lost server-acknowledged responses | Fault-injection / network drop E2E |
| **Submission Consistency** | `100%` idempotent under concurrent retries | Parallel duplicate `POST` stress test |

### 3.2 Progressive Load Testing Profiles (`k6` / Locust)
- **Profile 1 (Initial Baseline):** `100` concurrent active test-takers.
- **Profile 2 (MVP 1.0 Acceptance — Phase 5 Gate):** `500` concurrent active test-takers executing staggered starts, 15s response syncs, and a **simultaneous 60-second submission burst** at exam end.
- **Profile 3 (Growth Validation):** `2,000` concurrent sessions.
- **Profile 4 (Expansion Validation):** `5,000` → `10,000+` concurrent sessions.

### 3.3 Security, Compatibility & Accessibility Testing
- **Security Checks:** Automated check asserting `correct_option` / `SUPABASE_SERVICE_ROLE_KEY` never appear in Next.js client bundles or pre-submit API responses; rate-limit (`429`) verification; XSS/LaTeX injection tests (`<script>`, `onerror=`, KaTeX `\href` exploitation); malicious non-PDF upload rejection.
- **Browser & Device Matrix:** Chrome, Firefox, Safari (desktop + iOS), Android Chrome at `360px` mobile, `768px` tablet, and `1280px+` desktop viewports.
- **Accessibility:** Automated `axe-core` audit (WCAG 2.1 AA target), keyboard-only navigation through options and palette, screen-reader aria-labels on color-coded Question Palette buttons (`NFR-009`).

---

## 4. Test Data, CI Quality Gates & Definition of Done

### Test Data & Fixtures
- Deterministic sanitized fixtures derived from the AISSEE Class 6 & Class 9 structure (including KaTeX math, multi-question reading passages, and sample diagrams). Never use production student PII in test environments.

### CI Quality Gates (`.github/workflows/ci.yml`)
Every pull request must pass:
1. `npx tsc --noEmit` (strict TypeScript)
2. `npm run lint` (ESLint)
3. `npm test` (Vitest unit + integration suite)
4. `npm run build` (Next.js production build)
5. Python worker checks (`pytest` + schema validation) when `/ingestion` changes
6. Security & migration checks (SQL syntax/idempotency + bundle secret scan)

### Definition of Done (Per Increment)
- Acceptance criteria verified by automated tests written before/with implementation.
- All CI gates green with zero skipped/relaxed assertions.
- No regressions to existing CBT recovery or scoring flows.
- ADRs/docs updated if architectural boundaries or schemas changed.

---

## 5. Open Decisions

| ID | Topic | Decision Needed |
| :--- | :--- | :--- |
| **OD-TEST-01** | **E2E & Load Tooling** | Confirm Playwright for E2E and k6 (vs. Locust) for burst load testing in Phase 5. |
| **OD-TEST-02** | **Staging Supabase Strategy** | Ephemeral local Supabase (`supabase start`) in GitHub Actions vs. dedicated staging project for RLS integration tests. |
