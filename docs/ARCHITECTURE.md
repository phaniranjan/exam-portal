# Architecture Specification — Exam Portal

**Version:** 1.1  
**Status:** Draft for Review  
**Architecture Style:** Scalable Modular Monolith with Asynchronous Background Workers

---

## 1. Architecture Overview & Rationale

Exam Portal adopts a **Modular Monolith** centered on a stateless **Next.js (App Router)** web application paired with **asynchronous Python background workers** for compute- and AI-heavy tasks (PDF rasterization, Gemini extraction, image cropping, and future OMR/OCR).

### Why Modular Monolith + Async Workers?
- **No Premature Microservices:** Keeps deployment, local development, transactional scoring, and type safety simple for a small engineering team while enforcing strict internal domain boundaries.
- **Independent Worker Scaling:** PDF/image/AI workloads and deadline-expiry processing run outside Next.js request lifecycles, preventing timeouts or memory spikes during student exams.
- **Cloud-Agnostic Boundaries:** Domain logic stays pure TypeScript without cloud vendor lock-in; Supabase serves as the initial PostgreSQL/Auth/Storage candidate behind infrastructure adapters.

---

## 2. System Context & High-Level Component Diagram

```mermaid
flowchart TB
    Student["Student Browser (Mobile / Desktop)"]
    Admin["Admin / Reviewer Browser"]
    Edge["CDN + WAF + Load Balancer"]
    NextApp["Next.js Modular Monolith (App Router + Route Handlers)"]
    Auth["Auth Provider (JWT / Session)"]
    DB[("PostgreSQL (Supabase Candidate + Pooler)")]
    ObjStore[("Object Storage (PDFs & Diagrams)")]
    Queue["Durable Job Queue"]
    PyWorker["Python Async Workers (pdf2image + Gemini)"]
    TimerWorker["Expiry & Auto-Submit Worker"]

    Student -->|"HTTPS (Web / API)"| Edge
    Admin -->|"HTTPS (Admin / Review)"| Edge
    Edge --> NextApp

    NextApp -->|"User JWT / Session Auth"| Auth
    NextApp -->|"User-Scoped JWT & Privileged Server Queries"| DB
    NextApp -->|"Signed URLs / Uploads"| ObjStore
    NextApp -->|"Enqueue Ingestion / Re-eval"| Queue

    Queue --> PyWorker
    PyWorker -->|"Fetch PDF / Store Diagrams"| ObjStore
    PyWorker -->|"Store Drafts & Job Status"| DB
    TimerWorker -->|"Idempotent Auto-Submit on Expiry"| DB
```

---

## 3. Current Implementation vs. Target Architecture

| Layer / Capability | `[Current]` Repository Baseline | `[Proposed]` Target Architecture |
| :--- | :--- | :--- |
| **Presentation** | `app/page.tsx`, `app/test/[paperId]/page.tsx`, `components/exam/*` (`TestExamClient`, `QuestionCard`, `QuestionPalette`, `TimerHeader`, `SubmitModal`, `MathText`). | Add `(student)/dashboard`, `(student)/results/[attemptId]`, and `(admin)/admin/*` route groups; render diagrams; keep components purely presentational. |
| **Client State & Sync** | `hooks/useCBT.ts` stores full state and countdown timer in `localStorage` (`cbt_attempt_[paperId]`). | `localStorage` holds offline recovery buffer only; `useCBT` synchronizes changed responses every 10–15s (debounced) with server acknowledgements and single-tab lock. |
| **Application / API** | `app/api/submit-test/route.ts` evaluates answers; `lib/examService.ts` fetches paper bundle with mock fallback. | Dedicated API endpoints (`/api/exams`, `/api/attempts`, `/api/attempts/[id]/sync`, `/api/attempts/[id]/submit`, `/api/results/[id]`, `/api/admin/*`) calling application use-cases. |
| **Domain Logic** | Scoring inline in `app/api/submit-test/route.ts` and duplicated locally in `components/exam/TestExamClient.tsx`. | Pure, framework-free domain modules (`assessment/`, `attempts/`, `question-bank/`, `content-management/`) using TDD and risk-based coverage with exhaustive tests on critical business rules. |
| **Answer-Key Security** | `questions` table holds `correct_option` & `explanation`; `lib/examService.ts` uses `select('*')` and sends keys to client props. | Answer keys isolated in `question_answer_keys` with zero public RLS access; browser never receives keys or scoring metadata before submission. |
| **Database Access** | Direct `supabase` anon client in `lib/supabaseClient.ts`; permissive guest `user_attempts` RLS (`user_id IS NULL`). | Browser calls Next.js APIs only; Next.js uses user-scoped JWT client for student-owned reads (RLS-enforced) and `service_role` server client (`lib/supabaseServer.ts`, bypassing RLS) strictly after explicit app-layer auth/RBAC/ownership checks. |
| **Ingestion & Expiry** | Not yet implemented (`AGENTS.md` lists `/ingestion` as planned). | Standalone Python worker consuming durable queue jobs for PDF parsing, Gemini extraction, diagram cropping, plus background worker handling `TIME_EXPIRED` auto-submissions. |

---

## 4. Layered Architecture & Dependency Rules

All application code under `src/` (migrated incrementally from `lib/`, `app/`, and `hooks/`) follows strict inward dependency rules:

```mermaid
flowchart LR
    P["Presentation Layer (App Router Pages, Components, Hooks)"] --> A["Application Layer (Use Cases, DTOs, Auth Guards)"]
    A --> D["Domain Layer (Pure Entities, Scoring, Lifecycle Rules)"]
    A --> I["Infrastructure Layer (Repositories, Storage, Queue, Auth)"]
    I --> D
```

### Layer Responsibilities & Boundaries
1. **Presentation Layer (`app/`, `components/`, `hooks/`):**
   - Renders UI, manages local interaction state, formats KaTeX, and invokes Next.js APIs.
   - **Rule:** Zero direct Supabase/database calls, `service_role` imports, or authoritative scoring logic in client components.
2. **Application Layer (`src/application/`):**
   - Orchestrates use cases (`StartAttempt`, `SyncResponses`, `SubmitAttempt`, `ProcessExpiredAttempts`, `PublishPaper`, `EnqueueIngestion`, `ReEvaluateAttempts`), enforces explicit authentication, RBAC & resource ownership checks before any privileged (`service_role`) call, manages transactions/idempotency, and maps domain objects to safe DTOs.
3. **Domain Layer (`src/domains/`):**
   - Pure TypeScript rules independent of Next.js and Supabase:
     - `examination`: Exam/paper metadata, configuration rules, section distribution.
     - `question-bank`: Public question shapes, passages, immutable versions, per-paper language display rules (`ADR-009`).
     - `assessment`: Extensible Question Type Registry (`SingleChoice` for MVP 1.0; future types including `MultipleChoice`, `TrueFalse`, `Numerical`, `Matching`) and evaluation strategies.
     - `attempts`: Attempt state machine (`CREATED -> IN_PROGRESS -> SUBMITTED -> EVALUATED`), deadline checks (zero grace period), `submission_reason` (`USER_SUBMITTED | TIME_EXPIRED`), and session conflict validation.
     - `results`: Immutable evaluation revisions (`attempt_evaluations` + per-question `attempt_evaluation_items`), score aggregation, subject/topic analytics, traced re-evaluation snapshots.
     - `content-management`: Draft review workflow, four-eyes validation (`preparer !== reviewer`), immutable publishing rules.
     - `identity`: Role permissions and guardian-consent domain rules.
4. **Infrastructure Layer (`src/infrastructure/`):**
   - Implements repository interfaces against PostgreSQL/Supabase (separating user-scoped JWT clients from privileged `service_role` server clients), object storage adapters (signed URLs), job queue publisher, structured logging/metrics, and rate limiting.

---

## 5. Key Runtime Flows

### 5.1 Question Delivery & Answer-Key Protection (`SEC-001` / `FR-011`)
1. Student requests `GET /api/papers/[paperVersionId]` (or RSC loads via application service).
2. Application layer queries **only public question projection** (`question_versions` + `passages` + `diagrams`) excluding `question_answer_keys`.
3. Published paper payload is immutable and cacheable at CDN/application cache (`< 1 MB` compressed JSON excluding diagram images, `NFR-003`).
4. Diagrams are served via short-lived signed URLs or immutable versioned CDN URLs from Object Storage.

### 5.2 Attempt Lifecycle, Expiry & Response Synchronization (`FR-007`, `FR-008`, `FR-009`, `FR-010`)

```mermaid
stateDiagram-v2
    [*] --> CREATED: "POST /api/attempts"
    CREATED --> IN_PROGRESS: "Session initialized with expires_at"
    IN_PROGRESS --> IN_PROGRESS: "PATCH /api/attempts/[id]/sync (10-15s / debounced)"
    IN_PROGRESS --> SUBMITTED: "Manual submit (now < expires_at: USER_SUBMITTED) or Deadline reached/passed (now >= expires_at: TIME_EXPIRED)"
    SUBMITTED --> EVALUATED: "Transactional evaluation creates attempt_evaluations revision"
    EVALUATED --> [*]
```

- **Server-Authoritative Deadline (Zero Grace Period):** Server computes `expires_at = started_at + duration_minutes` (or scheduled exam end window, whichever is earlier) using the server's authoritative UTC clock. Browser countdown is display-only (`now` offset synced from server). There is **no grace period** on expiry.
- **Expiry as an Auto-Submit Event:** When `now >= expires_at` (including at the exact `expires_at` boundary), any late client submit or the background expiry worker transitions `IN_PROGRESS -> SUBMITTED` with `submission_reason = TIME_EXPIRED`, using the **last successfully synchronized responses** even when the student's browser is closed. Only requests arriving strictly when `now < expires_at` qualify as `USER_SUBMITTED`.
- **Concurrency-Safe & Idempotent Submission:** Submission and expiry workers acquire a row lock (`SELECT ... FOR UPDATE`) and perform an atomic conditional transition (`WHERE status = 'IN_PROGRESS'`). Idempotency keys are scoped uniquely per `(attempt_id, submit_idempotency_key)` (with canonical `request_hash`): a retry with the same key and payload returns the existing evaluated result (`200 OK`) without creating a second evaluation, while reusing the same key with a different payload is rejected (`422` / `409`). If a manual submit and background expiry sweep collide, only one transitions the attempt to `SUBMITTED`.
- **Multi-Tab Session Lock:** `StartAttempt` issues an `active_session_token` stored on the attempt and client session. Syncing with a stale token returns `409 Conflict`, preventing silent overwrite across tabs.
- **Debounced Incremental Sync:** Client buffers unsynced edits locally (`localStorage` recovery buffer) and dispatches `PATCH /api/attempts/[id]/sync` on a short debounce + 10–15s heartbeat with `{ clientVersion, idempotencyKey, changes }`. Only server-acknowledged changes are shown as saved.

---

## 6. Caching, Storage & Deployment Topology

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

## 7. Observability & Error Handling

- **Structured Logging:** JSON logs with `requestId`, `userId` (pseudonymized for students), `attemptId`, `paperVersionId`, `evaluationRevision`, and `jobId`; zero PII or answer keys in logs.
- **Tracing & Metrics:** OpenTelemetry instrumentation tracking API p95 latency (`Dashboard < 500 ms`, `First Question < 2 s`), sync failure rates, submission burst queue depth, DB pool saturation, and worker job failures.
- **Error Handling:** Typed domain errors (`AttemptExpiredError`, `SessionConflictError`, `UnauthorizedActionError`) mapped consistently to HTTP status codes (`400`, `401`, `403`, `409`, `422`, `429`, `500`) with safe student-friendly messages.

---

## 8. Open Decisions

| ID | Topic | Open Question |
| :--- | :--- | :--- |
| **OD-ARCH-01** | **Next.js Hosting Model** | Managed Next.js serverless hosting vs. containerized deployment considering connection pooling during submission bursts (`ADR-008`). |
| **OD-ARCH-02** | **Queue Technology** | PostgreSQL-backed queue (`pgmq` / `SKIP LOCKED` job table) for MVP vs. dedicated broker (Cloud Tasks / SQS / Redis BullMQ) prior to Phase 5 (`ADR-007`). |
| **OD-ARCH-03** | **Repository Refactoring Cadence** | Whether to introduce `src/domains/` immediately in Phase 1 or reorganize inside `lib/domains/` before migrating routes into `(student)` / `(admin)` route groups. |
