# Phase 5.6 — Cloud Infrastructure Activation Report

**Preflight & Provisioning Automation Status:** `IMPLEMENTED` / `CI_VALIDATED` (`infra/gcp/provision-staging.sh`, `scripts/phase56-preflight.mjs`, `scripts/bind-staging-worker-invoker.sh`)  
**Live Cloud Provisioning Status:** **`BLOCKED`** *(zero cloud mutations performed; `gcloud`, `supabase`, billing approvals, and GitHub `staging` environment unavailable in workspace)*

---

## 1. Activation Prerequisite Check (`npm run phase56:preflight`)

- **`gcpProjectApproved`:** `false` (**`BLOCKED`** on `OD-ARCH-01` — no approved GCP project ID, billing account, or region authorization).
- **`githubStagingEnvironmentReady`:** `false` (**`BLOCKED`** — `gh api repos/phaniranjan/exam-portal/environments` returned `total_count: 0`; `gh variable list` and `gh secret list` both returned `0`).
- **Local Cloud Tooling Check:** `gcloud` (`not installed`), `supabase` (`not installed`), `k6` (`not installed`), `psql` (`not installed`).
- **Zero Cloud Mutations Executed:** Stopped prior to any cloud API or billing calls per Section 2 guardrails (`$0.00` spent).

---

## 2. Reused & Verified Provisioning Inventory (`infra/staging/staging-inventory.json`)

| Resource | Planned GCP Region / Target | Provisioning Mechanism | Local / CI Validation | Cloud Status |
| :--- | :---: | :--- | :---: | :---: |
| Artifact Registry (`exam-portal-staging`) | `asia-south1` | `infra/gcp/provision-staging.sh` (`--dry-run` + mock `gcloud`) | **`CI_VALIDATED`** | **`BLOCKED`** |
| Service Accounts (`deployer`, `web-rt`, `worker-rt`) | `asia-south1` / global IAM | Separated SAs + service-level `roles/run.developer` | **`CI_VALIDATED`** | **`BLOCKED`** |
| Workload Identity Pool (`github-staging-pool`) & OIDC Provider (`github-staging-oidc`) | `global` | Exact `attribute.repo_env`, issuer URI, ACTIVE state, condition validation | **`CI_VALIDATED`** | **`BLOCKED`** |
| Secret Manager Secret Containers (`staging-*`, 5 secrets) | `asia-south1` (user-managed) | Separated accessors (`staging-supabase-service-role-key` shared temporary exception) | **`CI_VALIDATED`** | **`BLOCKED`** |
| Cloud Run Bootstrap (`exam-portal-web-staging`, `exam-portal-ingestion-staging`) | `asia-south1` | Owner bootstrap shells (`--allow-unauthenticated` web / `--no-allow-unauthenticated` worker) | **`CI_VALIDATED`** | **`BLOCKED`** |

---

## 3. Worker Credential Isolation Review (`staging-supabase-service-role-key`)

- **Current Usage Inspected:** [lib/supabaseServer.ts](../../lib/supabaseServer.ts) requires `SUPABASE_SERVICE_ROLE_KEY` on the Next.js Web server (`createPrivilegedServiceRoleClient`) for opaque PIN/cookie student sessions and `service_role` RPCs; [ingestion/worker/storage.py](../../ingestion/worker/storage.py) (`PrivateSupabaseStorageClient`) uses it exclusively for Supabase Storage HTTP REST (`/storage/v1/object/{bucket}/{path}`) on `exam-source-pdfs` and `exam-ingestion-artifacts`, while Postgres ingestion queries use the separate `DATABASE_URL` (`staging-ingestion-database-url`).
- **Exact Design Limitation:** Supabase Storage REST (`storage/v1`) authorizes anonymous/user JWTs via RLS or `service_role`; headless async workers without user JWTs require `service_role` unless migrated to S3-compatible bucket keys or control-plane signed URLs. Replacing REST auth with S3 Storage keys cannot be validated without a live hosted Supabase project and is deferred to a dedicated follow-up after provisioning.
- **Controlled Exception Retained:** `staging-supabase-service-role-key` remains accessible strictly to `exam-portal-staging-web-rt` and `exam-portal-staging-worker-rt` (subject to explicit `OD-ARCH-01` owner approval before live activation; never silently expanded).
