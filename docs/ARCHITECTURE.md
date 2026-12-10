# Architecture Specification — Exam Portal

**Version:** 1.0  
**Status:** Draft for Review  
**Architecture Style:** Scalable Modular Monolith with Asynchronous Background Workers

---

## 1. Architecture Overview & Rationale

Exam Portal adopts a **Modular Monolith** centered on a stateless **Next.js (App Router)** web application paired with **asynchronous Python background workers** for compute- and AI-heavy tasks (PDF rasterization, Gemini extraction, image cropping, and future OMR/OCR).

### Why Modular Monolith + Async Workers?
- **No Premature Microservices:** Keeps deployment, local development, transactional scoring, and type safety simple for a small engineering team while enforcing strict internal domain boundaries.
- **Independent Worker Scaling:** PDF/image/AI workloads and scheduled expiry sweeps run outside Next.js request lifecycles, preventing timeouts or memory spikes during student exams.
- **Cloud-Agnostic Boundaries:** Domain logic stays pure TypeScript without vendor lock-in; storage, queue, and hosting adapters live behind infrastructure interfaces.

---

## 2. System Context & High-Level Component Diagram

```mermaid
flowchart TB
    Student["Student Browser (Mobile / Desktop)"]
    Admin["Admin / Reviewer Browser"]
    Edge["CDN + WAF + Load Balancer"]
    NextApp["Next.js Modular Monolith (App Router + Route Handlers)"]
    Auth["Auth Provider (JWT / Session)"]
    DB[("PostgreSQL (Supabase + Pooler)")]
    ObjStore[("Object Storage (PDFs & Diagrams)")]
    Queue["Durable Job Queue"]
    PyWorker["Python Async Workers (pdf2image + Gemini)"]
    TimerWorker["Expiry & Maintenance Worker"]

    Student -->|"HTTPS (Web / API)"| Edge
    Admin -->|"HTTPS (Admin / Review)"| Edge
    Edge --> NextApp

    NextApp -->|"User JWT / Server Auth"| Auth
    NextApp -->|"User-Scoped & Privileged Queries"| DB
    NextApp -->|"Signed URLs / Uploads"| ObjStore
    NextApp -->|"Enqueue Ingestion / Re-eval"| Queue

    Queue --> PyWorker
    PyWorker -->|"Fetch PDF / Store Diagrams"| ObjStore
    PyWorker -->|"Store Drafts & Job Status"| DB
    TimerWorker -->|"Expire Overdue Attempts"| DB
```

---

## 3. Current Implementation vs. Target Architecture

| Layer / Capability | `[Current]` Repository Baseline | `[Proposed]` Target Architecture |
| :--- | :--- | :--- |
| **Presentation** | `app/page.tsx`, `app/test/[paperId]/page.tsx`, `components/exam/*` (`TestExamClient`, `QuestionCard`, `QuestionPalette`, `TimerHeader`, `SubmitModal`, `MathText`). | Add `(student)/dashboard`, `(student)/results/[attemptId]`, and `(admin)/admin/*` route groups; render diagrams; keep components purely presentational. |
| **Client State & Sync** | `hooks/useCBT.ts` stores full state and countdown timer in `localStorage` (`cbt_attempt_[paperId]`). | `localStorage` holds offline recovery buffer only; `useCBT` synchronizes changed responses every 10–15s (debounced) with server acknowledgements and single-tab lock. |
| **Application / API** | `app/api/submit-test/route.ts` evaluates answers; `lib/examService.ts` fetches paper bundle with mock fallback. | Dedicated API endpoints (`/api/exams`, `/api/attempts`, `/api/attempts/[id]/sync`, `/api/attempts/[id]/submit`, `/api/results/[id]`, `/api/admin/*`) calling application use-cases. |
| **Domain Logic** | Scoring inline in `submit-test/route.ts` and duplicated locally in `TestExamClient.tsx`. | Pure, framework-free domain modules (`assessment/`, `attempts/`, `question-bank/`, `content-management/`) with 100% unit-test coverage via TDD. |
| **Answer-Key Security** | `questions` table holds `correct_option` & `explanation`; `examService.ts` uses `select('*')` and sends keys to client props. | Answer keys isolated in `question_answer_keys` with zero public RLS access; browser never receives keys or scoring metadata before submission. |
| **Database Access** | Direct `supabase` anon client in `lib/supabaseClient.ts`; permissive guest `user_attempts` RLS (`user_id IS NULL`). | Browser calls Next.js APIs only; Next.js uses user-scoped JWT client for student reads and restricted server-side privileged client for scoring, keys, and admin mutations. |
| **Ingestion & Expiry** | Not yet implemented (`AGENTS.md` specifies `/ingestion` Python 3 scripts). | Standalone Python worker consuming durable queue jobs for PDF parsing, Gemini extraction, diagram cropping, plus scheduled/delayed attempt expiry. |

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
   - **Rule:** Zero direct Supabase/database calls or authoritative scoring logic in client components.
2. **Application Layer (`src/application/`):**
   - Orchestrates use cases (`StartAttempt`, `SyncResponses`, `SubmitAttempt`, `PublishPaper`, `EnqueueIngestion`), enforces RBAC & ownership checks, manages transactions/idempotency, and maps domain objects to safe DTOs.
3. **Domain Layer (`src/domains/`):**
   - Pure TypeScript rules independent of Next.js and Supabase:
     - `examination`: Exam/paper metadata, configuration rules, section distribution.
     - `question-bank`: Public question shapes, passages, versions, multilingual fields.
     - `assessment`: Extensible Question Type Registry (`SingleChoice`, `MultipleChoice`, future types) and evaluation strategies.
     - `attempts`: Attempt state machine (`CREATED -> IN_PROGRESS -> EXPIRED / SUBMITTED -> EVALUATED`), deadline checks, session conflict validation.
     - `results`: Score aggregation, subject/topic analytics, re-evaluation snapshots.
     - `content-management`: Draft review workflow, four-eyes validation (`preparer !== reviewer`), immutable publishing rules.
     - `identity`: Role permissions and guardian-consent domain rules.
4. **Infrastructure Layer (`src/infrastructure/`):**
   - Implements repository interfaces against PostgreSQL/Supabase, object storage adapters (signed URLs), job queue publisher, structured logging/metrics, and rate limiting.

---

## 5. Key Runtime Flows

### 5.1 Question Delivery & Answer-Key Protection (SEC-001 / FR-011)
1. Student requests `GET /api/papers/[paperVersionId]` (or RSC loads via application service).
2. Application layer queries **only public question projection** (`question_versions` + `passages` + `diagrams`) excluding `question_answer_keys`.
3. Published paper payload is immutable and cacheable at CDN/application cache (`< 1 MB` compressed JSON excluding diagram images, `NFR-003`).
4. Diagrams are served via short-lived signed URLs or immutable versioned CDN URLs from Object Storage.

### 5.2 Attempt Lifecycle, Sync & Authoritative Deadline (FR-007, FR-008, FR-009)

```mermaid
stateDiagram-v2
    [*] --> CREATED: "POST /api/attempts"
    CREATED --> IN_PROGRESS: "First question loaded / session started"
    IN_PROGRESS --> IN_PROGRESS: "PATCH /api/attempts/[id]/sync (10-15s / debounced)"
    IN_PROGRESS --> SUBMITTED: "POST /api/attempts/[id]/submit (before expires_at)"
    IN_PROGRESS --> EXPIRED: "Deadline reached (submit or background sweep)"
    SUBMITTED --> EVALUATED: "Transactional server scoring"
    EXPIRED --> EVALUATED: "Auto-score last synced responses"
    EVALUATED --> [*]
```

- **Server-Authoritative Deadline:** Server computes `expires_at = started_at + duration_minutes` (or scheduled exam end window, whichever is earlier). Browser countdown is display-only (`now` offset synced from server response header/payload). No grace period is allowed at submission; responses synchronized prior to `expires_at` are preserved and auto-evaluated if the deadline passes or browser closes.
- **Multi-Tab Session Lock:** `StartAttempt` issues an `active_session_token` stored in the attempt record and client memory/sessionStorage. Any sync with a stale token returns `409 Conflict`, prompting the student to take over or return to the active tab.
- **Incremental Response Sync:** Client queues dirty answers locally (`localStorage` recovery buffer) and dispatches `PATCH /api/attempts/[id]/sync` on a 1.5s debounce and a 10–15s heartbeat with `{ clientVersion, idempotencyKey, changes: [{ questionVersionId, response, paletteStatus, clientUpdatedAt }] }`. Only server-acknowledged entries are marked persisted in the UI.
- **Idempotent Submission:** `POST /api/attempts/[id]/submit` accepts an `idempotencyKey`. If the attempt is already `SUBMITTED` or `EVALUATED`, it returns the existing persisted result (`200 OK`) without re-scoring.

---

## 6. Caching, Storage & Deployment Topology

### Caching Strategy
- **Public Catalog & Immutable Published Papers:** Cacheable via Next.js `"use cache"` / CDN edge cache keyed by `paper_version_id` (zero invalidation bugs because published versions are immutable per `ADR-005`).
- **Dynamic User / Attempt Data:** Never cached at CDN; fetched dynamically inside `<Suspense>` boundaries (compatible with `cacheComponents: true` in [next.config.ts](file:///wsl.localhost/Ubuntu-26.04/home/phaniranjan/projects/exam-portal/next.config.ts)).
- **Distributed Cache (`[Future]`):** Introduce Redis when concurrent session rate-limiting, session lock checks, or hot paper reads outgrow PostgreSQL connection pool limits.

### Storage Architecture
- **PostgreSQL (Supabase):** Relational metadata, immutable question versions, protected answer keys, attempts, normalized results, ingestion jobs, and audit logs.
- **Object Storage:** Raw uploaded PDFs (`private`), rendered PDF review page PNGs (`private`), cropped question/explanation diagrams (`public/signed`), and future OMR/handwritten answer sheets (`private`).

### Deployment Topology Options (`ADR-008`)
- **Initial (`500` concurrent):** Stateless Next.js container/serverless deployment behind CDN + WAF, connected via Supabase connection pooler to PostgreSQL + Storage, plus 1–2 Python worker containers polling/consuming a durable queue.
- **Growth (`5,000+` concurrent):** Horizontally scaled Next.js instances behind load balancer, read-replicas or edge caching for published papers, Redis for session locks & rate limiting, dedicated worker autoscaling group.

---

## 7. Observability & Error Handling

- **Structured Logging:** JSON logs with `requestId`, `userId` (pseudonymized for students), `attemptId`, `paperVersionId`, and `jobId`; zero PII or answer keys in logs.
- **Tracing & Metrics:** OpenTelemetry instrumentation tracking API p95 latency (`Dashboard < 500 ms`, `First Question < 2 s`), sync failure rates, submission burst queue depth, DB pool saturation, and worker job failures.
- **Error Handling:** Typed domain errors (`AttemptExpiredError`, `SessionConflictError`, `UnauthorizedActionError`) mapped consistently to HTTP status codes (`400`, `401`, `403`, `409`, `422`, `429`, `500`) with safe student-friendly messages.

---

## 8. Open Decisions

| ID | Topic | Open Question |
| :--- | :--- | :--- |
| **OD-ARCH-01** | **Next.js Hosting Model** | Managed Next.js serverless hosting vs. containerized deployment (e.g., Cloud Run / ECS / Fly) considering connection pooling during submission bursts. |
| **OD-ARCH-02** | **Queue Technology** | PostgreSQL-backed queue (`pgmq` / job table) for MVP vs. dedicated broker (Cloud Tasks / SQS / Redis BullMQ) prior to Phase 5. |
| **OD-ARCH-03** | **Repository Refactoring Cadence** | Whether to introduce `src/domains/` immediately in Phase 1 or reorganize inside `lib/domains/` before migrating routes into `(student)` / `(admin)` route groups. |
