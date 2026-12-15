# Local Development Guide — Exam Portal

This guide covers the unified, repeatable local runtime for **Exam Portal** (AISSEE / JNVST modular monolith), running Next.js, the required local Supabase services backed by PostgreSQL 16, and the asynchronous Python PDF ingestion worker (`ADR-001`, `ADR-006`, `ADR-007`, `ADR-008`, `ADR-010`).

---

## 1. Local Runtime Architecture

The local environment runs **only** the Supabase services actually used by Exam Portal (PostgREST, GoTrue Auth, and Storage API behind a loopback Nginx gateway) paired with PostgreSQL 16—avoiding unneeded heavy containers (`Realtime`, `Studio`, `Analytics/Logflare`, `Vector`, `Edge Runtime`, `Imgproxy`, `Inbucket`, `Supavisor`).

```mermaid
flowchart LR
    Browser["Student / Guardian / Admin Browser"] --> Web["Next.js App Router (Host :3000)"]
    Web -->|"/rest/v1, /auth/v1, /storage/v1"| Gateway["Nginx Local Gateway (:54321)"]
    Gateway --> Rest["PostgREST (:3000 internal)"]
    Gateway --> Auth["GoTrue Auth (:9999 internal)"]
    Gateway --> Storage["Supabase Storage API (:5000 internal)"]
    Rest --> Pg["PostgreSQL 16 (:54322 -> :5432)"]
    Auth --> Pg
    Storage --> Pg
    Storage --> Volume["Docker Volume: local_storage_data"]
    Worker["Python Ingestion Worker (:8081)"] -->|"FOR UPDATE SKIP LOCKED (psycopg2)"| Pg
    Worker -->|"Private PDF Download / Diagram Upload"| Gateway
    Worker -->|"Multimodal Extraction"| Gemini["External Gemini API (GEMINI_API_KEY)"]
```

### Runtime Choices
- **Next.js (`next dev`) on Host (`127.0.0.1:3000`):** Fast local HMR/refresh without rebuilding container images on every TypeScript/React edit. Preserves the modular monolith (`app/`, `components/`, `src/`). No separate FastAPI backend exists or is added.
- **PostgreSQL 16 + Supabase Core in Docker Compose ([docker-compose.local.yml](../infra/local/docker-compose.local.yml)):** Bound strictly to `127.0.0.1` (`54322` for Postgres, `54321` for the HTTP gateway). Uses [`00-supabase-bootstrap.sh`](../infra/local/postgres-init/00-supabase-bootstrap.sh) to provision Supabase roles (`anon`, `authenticated`, `service_role`, `authenticator`, `supabase_auth_admin`, `supabase_storage_admin`) and `auth.uid()` compatible with both PostgREST JWT claims and SQL tests.
- **Python Ingestion Worker (`ingestion/worker`) on `127.0.0.1:8081`:**
  - Always prepares/verifies `ingestion/.venv` using `ingestion/requirements.txt` (avoiding global `pip install`).
  - `LOCAL_WORKER_RUNTIME=auto` (default) uses host `ingestion/.venv` if `poppler-utils` (`pdftoppm` and `pdfinfo`) is installed on `PATH`, and automatically falls back to the `worker-docker` Compose service built from [`ingestion/Dockerfile`](../ingestion/Dockerfile) (which bundles `poppler-utils` + `libpq5`) when host `poppler-utils` is unavailable.

---

## 2. Prerequisites

| Dependency | Version / Role | Notes |
| :--- | :--- | :--- |
| **Node.js & npm** | Node `20+`, npm `10+` | Required for Next.js, TypeScript, Vitest, and CLI orchestrator (`npm ci`). **Primary tested OS shell:** WSL Ubuntu `bash` (`AGENTS.md` Rule 14); native Windows PowerShell/CMD execution is unverified. |
| **Docker Engine / Docker Desktop** | Compose v2 (`docker compose`) | Runs PostgreSQL 16, GoTrue Auth, PostgREST, Storage API, Nginx gateway, and optional `worker-docker`. On Windows/WSL run `docker desktop start` if daemon is idle. |
| **Python 3** | Python `3.11+` (`python3 -m venv`) | Required for `ingestion/.venv` (`pytest`, worker runtime). |
| **Poppler Utils** *(optional on host)* | `pdftoppm`, `pdfinfo` | Only needed if forcing `LOCAL_WORKER_RUNTIME=host`; otherwise `auto` mode uses Docker's `ingestion-worker`. |
| **External Gemini API Key** | Google Gemini (`gemini-3.8-flash`) | Required only by the Python ingestion worker (`GEMINI_API_KEY`). Use `--skip-worker` to test Web + DB without Gemini. |

> **Zero Cloud Provisioning:** Local development never creates GCP/cloud resources or connects to staging/production databases.

---

## 3. First-Time Setup

1. Install Node dependencies:
   ```bash
   npm ci
   ```
2. Generate a fresh local environment file (`.env.local`, gitignored) with unique loopback-only secrets and locally signed JWT keys:
   ```bash
   npm run dev:env:init
   ```
3. Edit `.env.local` and set your external Google Gemini key (kept strictly server/worker-side; never prefixed with `NEXT_PUBLIC_`):
   ```dotenv
   GEMINI_API_KEY=<your-gemini-api-key>
   ```
   *(If you only want to run Next.js + PostgreSQL + Auth + Storage without Gemini extraction yet, you can leave the placeholder and pass `--skip-worker` to `npm run dev:up`.)*
4. Ensure Docker is running (`docker info` succeeds; on Windows/WSL run `docker desktop start` if needed).
5. Boot the complete local stack:
   ```bash
   npm run dev:up
   ```

---

## 4. Environment Configuration & Guardrails

See [`.env.example`](../.env.example) for the full documented template.

- **Pre-Startup Validation:** `npm run dev:up` validates environment variables **before** starting Docker or spawning processes.
- **Production & Remote Target Protection:** Local startup fails closed if:
  - `APP_ENV` is anything other than `local`
  - `APP_ORIGIN`, `NEXT_PUBLIC_APP_URL`, or `NEXT_PUBLIC_SUPABASE_URL` targets a non-loopback host, `*.supabase.co`, or protected patterns (`prod`, `production`, `staging`)
  - `DATABASE_URL` points to any non-loopback host or matches `prod` / `production` / `staging`
  - Deprecated Gemini model prefixes (`gemini-2.5`, `gemini-2.0`, `gemini-1.5`) are configured
  - Any `NEXT_PUBLIC_*` variable contains `SUPABASE_SERVICE_ROLE_KEY`, `STUDENT_SESSION_SECRET`, `LOCAL_JWT_SECRET`, `LOCAL_PG_PASSWORD`, or `GEMINI_API_KEY`
- **External Services Requiring Credentials:**
  - **Google Gemini API (`GEMINI_API_KEY`):** Required for real multimodal PDF extraction inside `ingestion/worker`.
  - **Google OAuth (optional):** Not required for local email/password GoTrue auth (`GOTRUE_MAILER_AUTOCONFIRM=true`) or student `username + PIN` sessions (`STUDENT_SESSION_SECRET`).

---

## 5. Lifecycle Commands (`dev:*`)

| Command | Purpose |
| :--- | :--- |
| `npm run dev:env:init` | Generates `.env.local` (pass `--force` to regenerate). |
| `npm run dev:up` | Validates `.env.local`, checks ports/Docker, starts Postgres + Supabase core, waits for readiness, applies pending migrations, seeds `supabase/seed.sql` if empty, prepares `ingestion/.venv`, starts Python worker + Next.js, and verifies `/ready` + `/api/ready`. Idempotent on repeat runs. |
| `npm run dev:up -- --skip-worker` | Starts Postgres + Supabase gateway + migrations + Next.js without requiring `GEMINI_API_KEY` or starting the ingestion worker. |
| `npm run dev:status` | Reports JSON readiness (`overall` + `reasonCode`: `FULL_STACK_HEALTHY`, `HEALTHY_WORKER_SKIPPED`, `DOCKER_UNAVAILABLE`, `DATABASE_UNAVAILABLE`, `SUPABASE_UNAVAILABLE`, `WORKER_UNAVAILABLE`, `WEB_UNAVAILABLE`, `PARTIALLY_RUNNING`). Intentionally skipped worker (`--skip-worker`) is treated as `HEALTHY`, not `DEGRADED`. |
| `npm run test:local:integration` | Runs the live Docker integration smoke test (Postgres, GoTrue signup, PostgREST RLS/catalog read, private Storage upload + signed download, migrations `001`–`024`, `/api/ready`, and non-destructive `dev:down`). Requires running Docker daemon. |
| `npm run dev:logs` | Tails `.local-dev/logs/*.log` and Compose container logs (optionally pass `web`, `worker`, or `infra`, and `-f` / `--follow`). |
| `npm run dev:down` | Gracefully stops managed Next.js/host-worker PIDs (`SIGTERM`) and stops Compose containers **without** deleting data volumes. |
| `npm run dev:reset -- --yes` | Destructive local-only reset: verifies loopback-only config, removes local volumes (`down -v`), restarts infra, re-applies all migrations `001`–`024`, and re-seeds baseline sample data. Refuses to run without `--yes`. |

---

## 6. Service URLs & Ports

| Service | Loopback Endpoint | Health / Verification URL |
| :--- | :--- | :--- |
| **Next.js Web & APIs** | `http://127.0.0.1:3000` | `http://127.0.0.1:3000/api/ready` (`databaseReachable: true`) |
| **Supabase HTTP Gateway** | `http://127.0.0.1:54321` | `http://127.0.0.1:54321/health` (`/rest/v1/`, `/auth/v1/`, `/storage/v1/`) |
| **PostgreSQL 16** | `127.0.0.1:54322` | `pg_isready -U postgres -d exam_portal_local` |
| **Python Ingestion Worker** | `http://127.0.0.1:8081` | `http://127.0.0.1:8081/ready` (`ready: true`, `hasError: false`) |

---

## 7. Database Migrations & Seed Safety

- Migrations `supabase/migrations/001_*.sql` through `024_*.sql` are compiled via [`scripts/build-staging-migration-batch.mjs`](../scripts/build-staging-migration-batch.mjs) and [`migrationSqlValidator.ts`](../src/infrastructure/db/migrationSqlValidator.ts), enforcing advisory lock `540054001` and SHA-256 checksum validation in `public.schema_migrations`, followed by `NOTIFY pgrst, 'reload schema'` so PostgREST exposes new tables/RPCs immediately.
- `npm run dev:up` applies migrations inside the running PostgreSQL 16 container (no host `psql` installation needed) and uses [`infra/local/seed-baseline.sql`](../infra/local/seed-baseline.sql) (`ON CONFLICT DO NOTHING` inside one atomic transaction creating the AISSEE paper, `question_versions`, `question_answer_keys`, and `test_paper_questions` compatible with migrations `002`–`024`) **only** when `public.exams` or `public.questions` is empty—never overwriting existing data and failing safely on inconsistent partial state.
- **Differences from Hosted Supabase:** Local auth uses `GOTRUE_MAILER_AUTOCONFIRM=true` (no SMTP/Inbucket), Storage uses local file volume (`local_storage_data`) instead of cloud object storage, Realtime WebSockets and Studio UI are omitted intentionally, and `ingestion-worker` cannot run in both `host` and `worker-docker` modes simultaneously on port `8081`.
- **Migration Checksum Drift:** If an already-applied migration was edited locally on an existing DB volume, `dev:up` fails closed. Either restore the migration file or explicitly reset your local DB with `npm run dev:reset -- --yes`.

---

## 8. PDF Ingestion Testing & Troubleshooting

### Testing Local PDF Ingestion (Phase 5.7 Prep)
1. Ensure `.env.local` has a valid `GEMINI_API_KEY` (`gemini-3.8-flash`) and run `npm run dev:up`.
2. Confirm both `http://127.0.0.1:3000/api/ready` and `http://127.0.0.1:8081/ready` report healthy.
3. Verify private buckets `exam-source-pdfs` and `exam-ingestion-artifacts` were seeded by migration `013_pdf_ingestion_pipeline.sql`.
4. Provision/sign in as an active `staff` user via GoTrue (`http://127.0.0.1:54321/auth/v1`) + `profiles` / `user_roles`, upload a sample PDF at `/admin/ingestion`, and monitor worker processing via `npm run dev:logs -- worker -f`.
5. Remember: extracted drafts land as unverified `PENDING` records in `public.extracted_questions` and require independent human answer-key/classification verification and four-eyes approval (`preparer !== reviewer`) before publication.

### Troubleshooting
- **Docker daemon unreachable:** Start Docker Desktop (`docker desktop start` on Windows/WSL or launch Docker Desktop UI), wait until `docker info` succeeds, then re-run `npm run dev:up`.
- **Port already in use (`3000`, `8081`, `54321`, `54322`):** `dev:up` aborts before killing unknown processes. Stop the conflicting process or override `LOCAL_WEB_PORT` / `INGESTION_HEALTH_PORT` / `LOCAL_SUPABASE_PORT` / `LOCAL_PG_PORT` in `.env.local`.
- **Host worker `poppler-utils` error:** Leaving `LOCAL_WORKER_RUNTIME=auto` avoids host `poppler-utils` requirements by running the `ingestion-worker` Docker container cleanly. Only set `LOCAL_WORKER_RUNTIME=host` if `pdftoppm` and `pdfinfo` are installed on the host.
- **Inspecting Python worker unit tests:**
  ```bash
  cd ingestion && ./.venv/bin/pytest -v
  ```

---

## 9. Safe Database Reset Procedure

Never use ad-hoc `DROP SCHEMA` commands. To wipe **only** the local loopback containers and volumes and re-run migrations + baseline seed from scratch:

```bash
npm run dev:reset -- --yes
```

`dev:reset` validates `APP_ENV=local` and loopback-only database/URL targets before removing Docker volumes (`down -v`) and fails closed if `--yes` (or `--confirm-local-reset`) is omitted.
