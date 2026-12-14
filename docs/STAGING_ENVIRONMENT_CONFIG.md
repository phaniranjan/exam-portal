# Staging Environment Configuration & Provisioning Guide — Exam Portal

**Status:** Provisioning Automation `IMPLEMENTED` / Cloud Staging Environment `NOT_PROVISIONED` (`BLOCKED` on cloud account, secrets & budget approval for `OD-ARCH-01` / `OD-TEST-02`)  
**Template:** [`.env.staging.example`](../.env.staging.example) | **Validator:** [`scripts/validate-staging-env.mjs`](../scripts/validate-staging-env.mjs) | **Topology:** [`infra/staging/docker-compose.staging.yml`](../infra/staging/docker-compose.staging.yml)

---

## 1. Environment Isolation Rules

1. **Zero Shared Credentials:** Staging MUST use a dedicated Supabase project (`ap-south-1`, Mumbai), dedicated `STUDENT_SESSION_SECRET` (`>= 32` chars, distinct from `SUPABASE_SERVICE_ROLE_KEY`), dedicated `GEMINI_API_KEY` quota, and non-production Cloud Run / container services.
2. **Fail-Closed Origin & Host Guards:**
   - `APP_ENV=staging`, `NODE_ENV=production`, and `ALLOW_UNAUTHENTICATED_DEMO=false` are mandatory.
   - `validateRuntimeConfig()` (`src/infrastructure/config/runtimeConfig.ts`) refuses `http://` origins, placeholder keys, short session secrets, and protected production domains (`exam-portal.in`, `.prod.`, etc.).
   - Proxy trust remains `EXAM_PORTAL_TRUSTED_PROXY_MODE=none` unless ingress proxy hops are explicitly verified (`EXAM_PORTAL_TRUSTED_PROXY_HOPS=1..10`).
3. **Separate Build-Time vs Runtime Secrets:**
   - **Build-time args ONLY:** `NEXT_OUTPUT_MODE=standalone`, `GIT_COMMIT_SHA`, `NEXT_PUBLIC_APP_COMMIT_SHA`.
   - **Runtime Secret Manager ONLY (never baked into OCI layers or `NEXT_PUBLIC_*`):** `SUPABASE_SERVICE_ROLE_KEY`, `STUDENT_SESSION_SECRET`, `DATABASE_URL` / `STAGING_MIGRATION_DB_URL`, `GEMINI_API_KEY`, `OBSERVABILITY_BEARER_TOKEN`.

---

## 2. Variable Contract

| Variable | Visibility | Requirement (`APP_ENV=staging`) | Purpose |
| :--- | :---: | :--- | :--- |
| `APP_ENV` / `NODE_ENV` | Runtime | `staging` / `production` | Enables fail-closed checks and production Next.js optimization |
| `APP_ORIGIN` / `NEXT_PUBLIC_APP_URL` | Public / Runtime | Mandatory `https://` non-production origin | CSRF origin validation & canonical OAuth redirect base |
| `NEXT_PUBLIC_SUPABASE_URL` | Public | Mandatory `https://` non-placeholder URL | Supabase staging project endpoint |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public | Mandatory non-placeholder anon key | Public catalog & guardian Auth PKCE client |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server Secret** | Mandatory server key (`!== anon`) | Privileged Next.js APIs & Python ingestion worker |
| `STUDENT_SESSION_SECRET` | **Server Secret** | `>= 32` chars, distinct from `service_role` | HMAC-SHA256 signing/verification of `ep-student-session` |
| `ALLOW_UNAUTHENTICATED_DEMO` | Runtime | `false` | Disables dev mock fallback |
| `EXAM_PORTAL_TRUSTED_PROXY_MODE` | Runtime | `none` (default) or `xff_rightmost` | Client IP extraction for rate limits |
| `OBSERVABILITY_WEBHOOK_URL` | Runtime (Optional) | `https://` collector endpoint | Receives redacted operational telemetry events |
| `OBSERVABILITY_BEARER_TOKEN` | **Server Secret** | Optional bearer secret | Authenticates telemetry webhook requests |
| `DATABASE_URL` | **Worker / Migration Secret** | `postgresql://...?sslmode=require` | Session/direct TLS Postgres URI for DDL & worker locks |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | **Worker Secret** / Config | Required key; `gemini-3.8-flash` (blocks `2.5`/`2.0`/`1.5`) | Structured PDF MCQ extraction |

---

## 3. Manual Cloud Provisioning Steps (When `OD-ARCH-01` Account & Budget Are Approved)

1. Provision a dedicated non-production **Supabase Pro** project in `ap-south-1` (Mumbai) with daily backups (and PITR add-on if validating PITR RPO/RTO).
2. Create private storage buckets `exam-source-pdfs` and `exam-ingestion-artifacts` with public access disabled (`private`).
3. Run the owner/bootstrap provisioning script (`bash infra/gcp/provision-staging.sh`) to audit pre-existing project/resource IAM policies fail-closed (`scripts/audit-staging-iam.mjs`), provision **Google Cloud** Artifact Registry (`exam-portal-staging` in `asia-south1`), Google Cloud **Secret Manager** secret containers (`staging-supabase-service-role-key`, `staging-student-session-secret`, `staging-observability-bearer-token`, `staging-ingestion-database-url`, `staging-gemini-api-key`), separated least-privilege service accounts (`exam-portal-staging-deployer`, `exam-portal-staging-web-rt`, `exam-portal-staging-worker-rt`), WIF (`attribute.repo_env`, with `roles/iam.workloadIdentityUser` providing `iam.serviceAccounts.getOpenIdToken` without granting `roles/iam.serviceAccountTokenCreator`), bootstrap Cloud Run service shells (`exam-portal-web-staging` port `3000` with initial `allUsers` invoker, `exam-portal-ingestion-staging` port `8081` with `--no-allow-unauthenticated` and deployer-only `roles/run.invoker`), and **service-level `roles/run.developer`** (zero project-level `roles/run.developer`, so routine CI never executes `run.services.setIamPolicy`).
   - **Temporary Shared Secret Exception:** `staging-supabase-service-role-key` is temporarily shared between `exam-portal-staging-web-rt` (required for server-side PIN-auth repositories and `service_role` RPCs) and `exam-portal-staging-worker-rt` (used only by `PrivateSupabaseStorageClient` for private bucket HTTP storage). `STAGING_MIGRATION_DB_URL` (CI migrations) and `staging-ingestion-database-url` (worker Postgres locks/drafts) remain separate. A follow-up task will replace worker `service_role` REST storage auth with scoped object-storage credentials.
   - **IAM Audit Scope Boundary:** `scripts/audit-staging-iam.mjs` inspects direct GCP project policy bindings and staging resource IAM policies (including strict role-to-principal validation for enabled Google-managed service agents, exact condition checks, and explicit `--approved-admin` / `STAGING_APPROVED_PROJECT_ADMINS` allowlisting for `roles/owner` with fail-closed rejection of unlisted `roles/owner`, `roles/editor`, `roles/viewer`, and `roles/resourcemanager.*`). It does **not**, by itself, prove the absence of inherited organization- or folder-level IAM bindings — organization/folder ancestry must be checked separately if the staging project lives inside a GCP Organization/Folder.
4. Populate GitHub `staging` environment variables & secrets (`STAGING_APP_ORIGIN`, `STAGING_WORKER_URL`, `STAGING_OBSERVABILITY_WEBHOOK_URL`, `STAGING_SUPABASE_URL`, `STAGING_SUPABASE_ANON_KEY`, `STAGING_SUPABASE_SERVICE_ROLE_KEY`, `STAGING_STUDENT_SESSION_SECRET`, `STAGING_MIGRATION_DB_URL`, `STAGING_GEMINI_API_KEY`, `STAGING_GCP_PROJECT_ID`, `STAGING_GCP_WORKLOAD_IDENTITY_PROVIDER`, `STAGING_GCP_SERVICE_ACCOUNT` set to `exam-portal-staging-deployer@<project>.iam.gserviceaccount.com`) along with explicit numeric Secret Manager version pins (`STAGING_SECRET_VER_SUPABASE_SERVICE_ROLE`, `STAGING_SECRET_VER_STUDENT_SESSION`, `STAGING_SECRET_VER_OBSERVABILITY_BEARER`, `STAGING_SECRET_VER_INGESTION_DB_URL`, `STAGING_SECRET_VER_GEMINI_API_KEY`; mutable `:latest` references are forbidden), and register the approved non-production staging URLs and DB target in [`load-tests/config/approved-targets.json`](../load-tests/config/approved-targets.json), [`infra/staging/approved-service-targets.json`](../infra/staging/approved-service-targets.json), and [`infra/staging/approved-db-targets.json`](../infra/staging/approved-db-targets.json) via reviewed PR.
5. Trigger workflow **Deploy Staging (Manual, Non-Production Only)** ([`deploy-staging.yml`](../.github/workflows/deploy-staging.yml)) using routine service-level `roles/run.developer` to validate config, apply checksum-verified locked SQL migrations, build/deploy containers pinned to checked-out `git rev-parse HEAD`, verify worker private IAM (`bind-staging-worker-invoker.sh --verify-only`), verify `/api/health`, `/api/ready`, headers, CSRF, auth, commit SHA, authenticated worker probes (`--profile FULL_STAGING`), and controlled telemetry delivery.
