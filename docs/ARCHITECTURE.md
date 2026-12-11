# Architecture Specification — Exam Portal

**Version:** 1.3
**Status:** Draft for Review
**Architecture Style:** Scalable Modular Monolith with Asynchronous Background Workers (API-First, Multi-Client Ready)

---

## 1. Architecture Overview & Rationale

Exam Portal adopts a **Modular Monolith** centered on a stateless **Next.js (App Router)** web application and API layer paired with **asynchronous Python background workers** for compute- and AI-heavy tasks (PDF rasterization, Gemini extraction, image cropping, and future OMR/OCR).

### Why Modular Monolith + Async Workers?
- **No Premature Microservices or Duplicate Backends:** Keeps deployment, local development, transactional scoring, and type safety simple for a small engineering team while serving Web today and future Android/iOS clients tomorrow through the **same backend APIs**. Do not introduce microservices or a separate FastAPI backend exclusively to support mobile clients.
- **Independent Worker Scaling:** PDF/image/AI workloads and deadline-expiry processing run outside Next.js request lifecycles, preventing timeouts or memory spikes during student exams.
- **Cloud-Agnostic Boundaries:** Domain and application logic stay pure TypeScript—independent of React, Next.js, browser APIs, and client UI—with Supabase as the initial PostgreSQL/Auth/Storage candidate behind infrastructure adapters.

---

## 2. System Context & High-Level Component Diagram

```mermaid
flowchart TB
    StudentWeb["Student Web Browser (Next.js App)"]
    MobileFuture["Future Mobile Clients (Android / iOS - Phase 9)"]
    Admin["Admin / Reviewer Browser"]
    Edge["CDN + WAF + Load Balancer"]
    NextApp["Next.js Modular Monolith (Web SSR + API-First Route Handlers)"]
    Auth["Auth Provider (OAuth 2.0 / OIDC + PKCE / JWT)"]
    DB[("PostgreSQL (Supabase Candidate + Pooler)")]
    ObjStore[("Object Storage (PDFs & Diagrams)")]
    Queue["Durable Job Queue"]
    PyWorker["Python Async Workers (pdf2image + Gemini)"]
    TimerWorker["Expiry & Auto-Submit Worker"]
    PushFuture["Advisory Push Gateway (Future Phase 9)"]

    StudentWeb -->|"HTTPS (Web / API)"| Edge
    MobileFuture -->|"Authenticated HTTPS APIs Only (No Direct DB)"| Edge
    Admin -->|"HTTPS (Admin / Review)"| Edge
    Edge --> NextApp

    NextApp -->|"User JWT / Session Auth"| Auth
    NextApp -->|"User-Scoped JWT & Privileged Server Queries"| DB
    NextApp -->|"Signed URLs / Uploads"| ObjStore
    NextApp -->|"Enqueue Ingestion / Re-eval / Alerts"| Queue

    Queue --> PyWorker
    Queue -.->|"Advisory Reminders & Alerts"| PushFuture
    PyWorker -->|"Fetch PDF / Store Diagrams"| ObjStore
    PyWorker -->|"Store Drafts & Job Status"| DB
    TimerWorker -->|"Idempotent Auto-Submit on Expiry"| DB
```

---

## 3. Current Implementation vs. Target Architecture

| Layer / Capability | `[Current]` Repository Baseline | `[Proposed]` Target Architecture |
| :--- | :--- | :--- |
| **Presentation** | `app/page.tsx`, `app/test/[paperId]/page.tsx`, `components/exam/*` (`TestExamClient`, `QuestionCard`, `QuestionPalette`, `TimerHeader`, `SubmitModal`, `MathText`). | Add guardian/student auth routes (`/guardian/*`, `/login`), `(student)/dashboard`, `(student)/results/[attemptId]`, and `(admin)/admin/*` route groups; render diagrams; keep components purely presentational. Future native Android/iOS UI (`Phase 9`) consumes the same HTTP APIs (Next.js UI components are not reused natively). |
| **Client State & Sync** | `hooks/useCBT.ts` stores local recovery buffer and syncs deltas via `POST /api/attempts`, `PATCH /api/attempts/[id]/sync`, and `POST /api/attempts/[id]/submit`. | Client storage (`localStorage` on web; encrypted local storage on future mobile) acts strictly as a recovery buffer alongside the common incremental sync contract (`10–15s` + debounced) with server acknowledgements and session locks. |
| **Application / API** | `src/application/` attempt submission & exam services backing `/api/attempts*` and legacy compatibility `/api/submit-test`; `lib/examService.ts` uses `PUBLIC_QUESTION_COLUMNS` allowlist DTOs. | Full API-first HTTP endpoints (`/api/auth/student/*`, `/api/guardian/*`, `/api/exams`, `/api/attempts*`, `/api/results/[id]`, `/api/admin/*`) documented with OpenAPI, returning validated DTOs separate from DB models. |
| **Domain Logic** | `src/domain/assessment/` and `src/domain/attempts/` pure TDD modules (`scoring`, `lifecycle`) with unit tests. | Expand with `examination/`, `question-bank/`, `results/`, `content-management/`, and `identity/` (guardian-consent, PIN lockout policy, separated auth sessions) pure TypeScript modules independent of React, Next.js, and browser APIs. |
| **Answer-Key Security** | `question_answer_keys` isolated in migration `002`; Stage B column-level `SELECT` on `questions` enforced in `004_stage_b_privilege_lockdown.sql`; `PUBLIC_QUESTION_COLUMNS` DTO allowlist enforced. | Maintain strict `question_answer_keys` isolation with zero public/student access; clients never receive keys or scoring metadata before submission (`EVALUATED`). |
| **Database Access** | `lib/supabaseServer.ts` separates user-scoped JWT vs. explicit `service_role` server access; transactional RPCs (`003`) + Stage B RLS lockdown (`004`) block anonymous/direct `user_attempts` mutations. | Clients (web and future mobile) call HTTPS backend APIs only—never direct privileged DB access. Guardians verify email via auth provider; students authenticate with `username + PIN` via opaque server-managed `auth_sessions` (no Supabase Auth JWT / `auth.uid()` is `NULL`), so all student reads/mutations run through Next.js APIs using `service_role` after explicit session, role, consent, and `user_id` ownership verification. |
| **Ingestion & Expiry** | Not yet implemented (`AGENTS.md` lists `/ingestion` as planned). | Standalone Python worker consuming durable queue jobs for PDF parsing, Gemini extraction, diagram cropping, plus background worker handling `TIME_EXPIRED` auto-submissions. |

---

## 4. Layered Architecture & Dependency Rules

All application code under `src/` (migrated incrementally from `lib/`, `app/`, and `hooks/`) follows strict inward dependency rules:

```mermaid
flowchart LR
    P["Presentation Clients (Next.js Web / Future Android & iOS)"] --> API["API Boundary (OpenAPI Contracts & DTO Validation)"]
    API --> A["Application Layer (Use Cases, DTOs, Auth Guards)"]
    A --> D["Domain Layer (Pure Entities, Scoring, Lifecycle Rules)"]
    A --> I["Infrastructure Layer (Repositories, Storage, Queue, Auth)"]
    I --> D
```

### Layer Responsibilities & Boundaries
1. **Presentation Layer (Web: `app/`, `components/`, `hooks/`; Future Mobile: Phase 9):**
   - Renders platform-specific UI, manages local recovery buffer, formats KaTeX/math, detects network connectivity, and invokes authenticated HTTPS APIs.
   - **Rule:** Zero direct PostgreSQL/`service_role` access or authoritative scoring/deadline logic in any web or mobile client. Next.js UI components are web-only and are not assumed reusable in native mobile apps.
2. **Application Layer (`src/application/`):**
   - Framework-agnostic use cases (`StartAttempt`, `SyncResponses`, `SubmitAttempt`, `ProcessExpiredAttempts`, `GenerateMockPaper`, `PublishPaper`, `EnqueueIngestionBatch`, `ReEvaluateAttempts`), enforcing explicit authentication, RBAC & resource ownership checks before any privileged (`service_role`) call, managing transactions/idempotency, and mapping domain entities to versioned API DTOs.
3. **Domain Layer (`src/domains/`):**
   - Pure TypeScript rules completely independent of React, Next.js, browser APIs, and Supabase:
     - `examination`: Exam/paper metadata, configuration rules, section distribution, `paper_blueprints` validation, and fail-closed `MockPaperGenerator` (exam/class isolation, no silent constraint relaxation, pinned `question_version_id`s + `random_seed`).
     - `question-bank`: Public question shapes, passages, immutable versions, classification taxonomy (`subject`, `topic`, `subtopic`, `difficulty`), per-paper language display rules (`ADR-009`), and historical vs. reusable bank rules (`ADR-011`).
     - `assessment`: Extensible Question Type Registry (`SingleChoice` for MVP 1.0; future types including `MultipleChoice`, `TrueFalse`, `Numerical`, `Matching`) and evaluation strategies.
     - `attempts`: Attempt state machine (`CREATED -> IN_PROGRESS -> SUBMITTED -> EVALUATED`), deadline checks (zero grace period), `submission_reason` (`USER_SUBMITTED | TIME_EXPIRED`), and session conflict validation.
     - `results`: Immutable evaluation revisions (`attempt_evaluations` + per-question `attempt_evaluation_items`), score aggregation, subject/topic analytics, traced re-evaluation snapshots.
     - `content-management`: Draft review workflow, four-eyes validation (`preparer !== reviewer`), immutable publishing rules.
     - `identity`: Provider-independent account roles, guardian-to-student (`1 -> N`) onboarding, verifiable parental consent rules, PIN lockout/reset policies, separated guardian vs. student auth-session revocation, account recovery/erasure rules, and future school-managed account extensions.
4. **Infrastructure Layer (`src/infrastructure/`):**
   - Implements repository interfaces against PostgreSQL/Supabase (separating public/provider-authenticated JWT clients for catalog & guardian-auth reads from privileged `service_role` server clients for opaque-session student reads/writes, scoring, and admin ops after explicit app-layer auth/ownership checks), object storage adapters (short-lived signed URLs), job queue publisher, push notification dispatchers (future), structured logging/metrics, and rate limiting.

---

## 5. API-First Architecture & Client Boundaries (`ADR-010`)

### 5.1 API Contracts, DTOs & Versioning
- **OpenAPI (HTTP API Contract):** Defines backend HTTP endpoints (`/api/*`), HTTP methods, authentication and RBAC requirements, endpoint-level request/response DTOs, and standard structured error responses (`{ error: { code, message, details?, requestId } }`) across Web and future Android/iOS clients.
- **JSON Schema (Reusable Payload Structures):** Defines reusable question, response, extraction, and shared domain payload structures referenced by OpenAPI definitions—complementing OpenAPI rather than serving as a competing source of truth.
- **Generated Client Types:** Client types (`TypeScript` for Web and React Native; target-language types such as `Dart` if an alternative mobile stack is chosen) are generated or derived from the relevant OpenAPI and JSON Schema contracts alongside suitable pure non-UI utilities (validators, formatters, type guards).
- **DTO Separation:** API request/response DTOs are strictly separated from PostgreSQL database row models so internal schema evolutions (such as `attempt_evaluations` or `question_answer_keys`) do not leak internal columns or break clients.
- **Request Validation & Standard Error Format:** Every API handler validates inputs strictly against schema (returning `400`/`422` validation details), enforces authentication (`401`) and RBAC/ownership (`403`), and returns consistent structured errors (`{ error: { code, message, details?, requestId } }`).
- **Compatibility & Versioning Principles:** Maintain backward-compatible additive changes (optional fields) across existing routes. Avoid premature URI versioning (`/api/v2/...`) until breaking contract changes genuinely justify parallel version maintenance.

### 5.2 Shared Backend Capabilities vs. Client Responsibilities

| Responsibility Area | Shared Backend (`Next.js API + Workers`) — Authoritative | Client (`Web` / Future `Android & iOS`) — Non-Authoritative |
| :--- | :--- | :--- |
| **Identity & Auth Sessions (`OD-SEC-01`)** | Verified guardian email auth (Supabase Auth initially) + server-side student `username + PIN` credential/session service, provider-independent RBAC, PIN hashing/lockout, separated guardian vs. student session revocation. | Guardian email login, student `username + PIN` login UI, secure session cookie (`HTTP-only` on Web; `Keystore`/`Keychain` + PKCE where applicable on Mobile). |
| **Exams & Content** | Exam catalog, permitted languages (`ADR-009`), immutable paper/question versions, signed media URLs. | Fetching & rendering paper payloads, platform-native navigation & accessibility. |
| **Exam Timing & State** | Attempt creation, `started_at`/`expires_at` (UTC), `now >= expires_at` deadline enforcement, `TIME_EXPIRED` sweep. | Display-only countdown timer synchronized to server offset; network connectivity detection. |
| **Attempt Sessions & Sync** | `active_session_token` attempt lock (`409`), version checks, idempotency, durable persistence, acks. | Local recovery buffer (`localStorage` on Web; encrypted store on Mobile) for unsynced deltas. |
| **Scoring & Results** | Answer validation, negative marking, `attempt_evaluations` revision history, analytics. | Rendering post-evaluation scorecard, review explanations, and history. |
| **Media & Notifications** | Signed upload URL generation, AV/magic-byte checks, enqueueing advisory push alerts. | Camera/document capture & upload (`Phase 8+`), handling advisory push notifications. |

---

## 6. Key Runtime Flows

### 6.1 Question Delivery & Answer-Key Protection (`SEC-001` / `FR-011`)
1. Client (web or mobile) requests `GET /api/papers/[paperVersionId]` (or web RSC loads via application service).
2. Application layer queries **only public question projection** (`question_versions` + `passages` + `diagrams`) excluding `question_answer_keys`.
3. Published paper payload is immutable, compact (`< 1 MB` compressed JSON excluding media, `NFR-003`), and cacheable at CDN/application cache.
4. Diagram images are served via short-lived signed URLs or immutable versioned CDN URLs from Object Storage.

### 6.2 Attempt Lifecycle & Common Cross-Client Synchronization Contract (`FR-007`, `FR-008`, `FR-009`, `FR-010`)

```mermaid
stateDiagram-v2
    [*] --> CREATED: "POST /api/attempts"
    CREATED --> IN_PROGRESS: "Session initialized with expires_at (UTC)"
    IN_PROGRESS --> IN_PROGRESS: "PATCH /api/attempts/[id]/sync (debounced + 10-15s)"
    IN_PROGRESS --> SUBMITTED: "Manual submit (now < expires_at: USER_SUBMITTED) or Deadline reached/passed (now >= expires_at: TIME_EXPIRED)"
    SUBMITTED --> EVALUATED: "Transactional evaluation creates attempt_evaluations revision"
    EVALUATED --> [*]
```

#### Common Web & Mobile Sync Rules
- **Server-Authoritative Deadline (Zero Grace Period):** Server computes `expires_at = started_at + duration_minutes` (or scheduled exam end window, whichever is earlier) using the server's authoritative UTC clock. Browser and mobile timers are display-only (`now` offset synced from server). When `now >= expires_at` (including at the exact `expires_at` boundary), offline activity never extends the deadline or grants a grace period: sync requests are rejected, and any late submit or the background expiry worker transitions `IN_PROGRESS -> SUBMITTED` with `submission_reason = TIME_EXPIRED` using the **last successfully synchronized responses**.
- **Authoritative Acknowledgements & Recovery Buffer:** Clients may retain unsynced changed responses locally (`localStorage` on Web; device-local encrypted storage on Mobile) during network drops or app restarts, but **responses never acknowledged by the backend must not be presented as server-persisted answers** (UI shows `"Pending sync"` / `"Offline"` until server ack).
- **Version Checks, Idempotency & Concurrency:** Sync requests (`PATCH /api/attempts/[id]/sync`) carry `{ activeSessionToken, clientVersion, idempotencyKey, changes }`. Idempotency keys are scoped uniquely per `(attempt_id, sync_idempotency_key)` and `(attempt_id, submit_idempotency_key)` with a canonical `request_hash`: matching retries return the stored ack/result (`200 OK`) without creating a second evaluation, while reusing a key with a mismatched payload returns `422` / `409`. Submission/expiry locks the attempt row (`FOR UPDATE`) and executes `WHERE status = 'IN_PROGRESS'`.
- **Separated Auth/Device Sessions vs. Examination Attempt Sessions:**
  - **Authentication / Device Session:** Identifies the authenticated user and device, manages access/refresh tokens, and supports logout and remote device/session revocation (preventing revoked devices from making further authenticated API calls).
  - **Examination Attempt Session (`active_session_token`, `ADR-004`):** Controls synchronization ownership for a specific attempt, prevents stale tabs or devices from overwriting newer responses (`409 Conflict` for stale tokens), and supports explicit attempt-session takeover with audit history (`TAB_TAKEOVER`).
  - Remote device revocation never silently rewrites, extends, or bypasses an examination attempt's server-authoritative UTC deadline (`now >= expires_at`), zero grace period, idempotency rules, or automatic submission (`TIME_EXPIRED`) of the last successfully synchronized answers.

#### Synchronization Failure Scenarios Matrix

| Failure Scenario | Expected Client & Backend Behavior |
| :--- | :--- |
| **Network loss during response sync** | Changed answers stay queued in the local recovery buffer with `"Pending sync"` state; client retries with backoff on reconnect using the same `sync_idempotency_key`. |
| **Browser refresh or mobile app crash & restart** | Client reloads server-acknowledged state (`GET /api/attempts/[id]`), merges any unacknowledged local edits if `now < expires_at`, and resumes syncing (or displays finalized result if `TIME_EXPIRED` already occurred). |
| **Duplicate synchronization requests** | Backend detects existing `(attempt_id, sync_idempotency_key)` with matching `request_hash` and returns the original `200 OK` server ack idempotently without duplicate mutations. |
| **Delayed acknowledgements** | Client tracks monotonic `clientVersion` / pending queue IDs; late acks confirm only the matching batch version without overwriting newer local edits made afterward. |
| **Multiple devices or browser tabs** | Server rejects requests carrying a superseded `active_session_token` with `409 Conflict`, preventing silent overwrite and prompting explicit session takeover or exit. |
| **Deadline reached while offline (`now >= expires_at`)** | Background expiry worker transitions the attempt to `SUBMITTED` (`TIME_EXPIRED`) using the last server-acknowledged answers. When the client reconnects, sync/submit is rejected as past deadline (or returns the already-evaluated result) and un-synced offline changes are discarded from scoring. |
| **Submission retry after network timeout** | Client retries `POST /api/attempts/[id]/submit` with the same `submit_idempotency_key` and payload; backend returns the single persisted `attempt_evaluations` result (`200 OK`) without creating a duplicate evaluation. |

### 6.3 Historical Papers vs. Mock Paper Generation Flow (`ADR-011`)
1. **Historical Papers (`HISTORICAL_OFFICIAL`):** Served directly from immutable `test_paper_versions` pinning exact `question_version_id`s, original ordering, original unshuffled options (`allow_option_shuffle = false`), passages, marks, duration, and language configuration. All provenance (`source_document_id`, `source_page`, `origin_year`) and classification (`subject`, `topic`, `subtopic`, `difficulty`) are read from the immutable `question_versions` snapshot—never mutable parent rows.
2. **Blueprint-Driven Mock Generation (`GENERATED_MOCK`):**
   - `GenerateMockPaper` accepts a validated `paper_blueprint` (`exam_id`, `target_class`, distributions for subject/topic/subtopic/difficulty, total count, marks, duration, language rules, option-shuffle flag, and configurable recency/repeat rules).
   - **Strict Student Eligibility:** Student-facing generation queries **only** `question_versions` with `status = 'published'` matching `exam_id` and `target_class` (zero cross-exam/cross-class mixing unless explicitly approved), preventing logical duplicates via `UNIQUE (paper_version_id, question_id)`. Admin preview generation against unreleased `approved` questions runs as a separate privileged workflow (`paper_origin = 'ADMIN_PREVIEW'`, `is_student_visible = false`).
   - **Logical Recency & Fail-Closed Guarantee:** Recency exclusion checks attempt history by **logical `question_id`** (with optional wrong-answer repetition opt-in). If eligible candidates in any requested distribution bucket are insufficient, generation **fails closed** with bucket-level shortfall diagnostics rather than silently relaxing constraints.
   - **Lifecycle, Option Orders & Reproducibility:** Draft generated papers may be discarded or regenerated (regeneration creates a new `generated_paper_runs` + `test_paper_version`). Once `published` or referenced by any `user_attempt`, paper versions are strictly immutable. At attempt start, `user_attempts.question_option_orders` records the exact displayed `option_id` sequence per question (a random seed alone is insufficient); scoring always maps selected canonical `option_id` to `question_answer_keys` (never display position), and Review Mode reconstructs the exact option sequence seen by the candidate.

---

## 7. Future Notifications & Device Capabilities Extension Points (`Phase 8–9`)

- **Push Notification Events (Advisory Only):** Examination schedule reminders, result availability (`attempt_evaluations` ready), account/security alerts (new device login, password/guardian change), and remote session/device revocation signals. **Push notifications must never be authoritative for examination timing, automatic submission, or deadline enforcement.**
- **Device Capabilities:** Platform-native camera/gallery integration for future paper-based answer sheet uploads (`Phase 8`), uploading strictly via backend-issued short-lived signed URLs rather than direct storage credentials.

---

## 8. Future Mobile Technology Direction (`ADR-010`)

- **Preferred Candidate:** **React Native with Expo** (`TypeScript` continuity with Next.js, shared OpenAPI/JSON Schema generated types and pure non-UI utilities, mature native Keystore/Keychain, offline storage, push, and accessibility bindings).
- **Alternative:** **Flutter** (cohesive Dart SDK with cross-platform UI rendering and native platform channels/plugins, while requiring separate Dart contract codegen and Dart ramp-up alongside the TypeScript stack).
- **Scope Guard:** Detailed in `ADR-010` (`Status: Proposed`, reversible prior to Phase 9). Do **not** create a mobile monorepo or install mobile packages during Web MVP Phases 1–6.

---

## 9. Caching, Storage & Deployment Topology

### Caching Strategy
- **Public Catalog & Immutable Published Papers:** Cacheable via Next.js `"use cache"` / CDN edge cache keyed by `paper_version_id` (zero invalidation bugs because published versions are immutable per `ADR-005`).
- **Dynamic User / Attempt Data:** Never cached at CDN; fetched dynamically inside `<Suspense>` boundaries (compatible with `cacheComponents: true` in `next.config.ts`).
- **Distributed Cache (`[Future]`):** Introduce Redis when concurrent session rate-limiting, session lock checks, or hot paper reads outgrow PostgreSQL connection pool limits.

### Storage Architecture
- **PostgreSQL (Supabase candidate):** Relational metadata, immutable question versions, protected answer-key revisions, attempts, evaluation revision histories, ingestion jobs, and audit logs.
- **Object Storage:** Raw uploaded PDFs (`private`), rendered PDF review page PNGs (`private`), cropped question/explanation diagrams (`public/signed`), and future OMR/handwritten answer sheets (`private`).

### Deployment Topology Options (`ADR-008`)
- **Initial (`500` concurrent):** Stateless Next.js container/serverless deployment behind CDN + WAF, connected via Supabase connection pooler to PostgreSQL + Storage, plus isolated Python ingestion and deadline-expiry workers.
- **Growth (`5,000+` concurrent / `100,000` registered):** Horizontally scaled Next.js instances behind load balancer, read-replicas or edge caching for published papers, Redis for session locks & rate limiting, dedicated worker autoscaling group.

---

## 10. Observability & Error Handling

- **Structured Logging:** JSON logs with `requestId`, `clientPlatform` (`web | android | ios`), `userId` (pseudonymized for students), `attemptId`, `paperVersionId`, `evaluationRevision`, and `jobId`; zero PII, auth tokens, or answer keys in logs.
- **Tracing & Metrics:** OpenTelemetry instrumentation tracking API p95 latency (`Dashboard < 500 ms`, `First Question < 2 s`), sync failure rates, `409` session conflict rates, submission burst queue depth, DB pool saturation, and worker job failures.
- **Error Handling:** Typed domain errors (`AttemptExpiredError`, `SessionConflictError`, `IdempotencyKeyConflictError`, `UnauthorizedActionError`) mapped consistently to HTTP status codes (`400`, `401`, `403`, `409`, `422`, `429`, `500`) across all clients.

---

## 11. Open Decisions

| ID | Topic | Open Question |
| :--- | :--- | :--- |
| **OD-ARCH-01** | **Next.js Hosting Model** | Managed Next.js serverless hosting vs. containerized deployment considering connection pooling during submission bursts (`ADR-008`). |
| **OD-ARCH-02** | **Queue Technology** | PostgreSQL-backed queue (`pgmq` / `SKIP LOCKED` job table) for MVP vs. dedicated broker (Cloud Tasks / SQS / Redis BullMQ) prior to Phase 5 (`ADR-007`). |
| **OD-ARCH-03** | **Repository Refactoring Cadence** | Whether to introduce `src/domains/` immediately in Phase 1 or reorganize inside `lib/domains/` before migrating routes into `(student)` / `(admin)` route groups. |
| **OD-ARCH-04** | **OpenAPI Generation Workflow** | Code-first OpenAPI generation from Zod/TypeScript route schemas vs. spec-first OpenAPI YAML driving server validation and client SDK generation (`ADR-010`). |
