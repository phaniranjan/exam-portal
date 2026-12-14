# Phase 5.5 — Staging Deployment Validation Report

**Deployment Automation & Validation Suite:** `IMPLEMENTED` / `CI_VALIDATED` ([`.github/workflows/deploy-staging.yml`](../../.github/workflows/deploy-staging.yml), [`stagingActivationSuite.ts`](../../src/infrastructure/deployment/stagingActivationSuite.ts))  
**Live Cloud Staging Deployment:** **`BLOCKED`** *(not `STAGING_DEPLOYED`, not `STAGING_VALIDATED`)*

---

## 1. Deployment Verification Matrix

| Check / Endpoint | Implementation Reference | Local / CI Status | Cloud Staging Status |
| :--- | :--- | :---: | :---: |
| Next.js SSR & API-first build + bundle secret isolation (`verify:bundle`) | `Dockerfile`, `.github/workflows/deploy-staging.yml` | **`CI_VALIDATED`** | **`BLOCKED`** |
| Controlled SQL migrations (`schema_migrations`, advisory lock `540054001`, lexical subset validator, pinned DB allowlist) | `scripts/apply-staging-migrations.sh`, `src/infrastructure/db/migrationSqlValidator.ts` | **`CI_VALIDATED`** | **`BLOCKED`** |
| Python ingestion worker container (`poppler-utils`, `PORT`/`8081`, minimal `/health` & `/ready` omitting `lastJobId`/`lastErrorDiagnostic`) | `ingestion/Dockerfile`, `ingestion/worker/health.py` | **`CI_VALIDATED`** | **`BLOCKED`** |
| Pinned Secret Manager versions (`^[1-9][0-9]*$`, zero `:latest`) & WIF auth | `.github/workflows/deploy-staging.yml` | **`CI_VALIDATED`** | **`BLOCKED`** |
| Live `/api/health` (`commitSha`, explicit `commitShaMatched`), `/api/ready` (`200`), HTTPS DNS, real Supabase JWT RLS, security headers, cache-control, structured no-leak probe, worker `ready === true`, bounded timeouts & allowlist checks | `scripts/run-phase55-staging-validation.mjs` (`WEB_ONLY` / `FULL_STAGING`) | **`CI_VALIDATED`** *(loopback)* | **`BLOCKED`** / **`NOT_MEASURED`** |

---

## 2. Deployment Metadata (Current Baseline)

- **Branch / Base Commit:** `feat/phase5-5-cloud-staging-live-validation` from `main` (`4f029e82a7d7363efadf49b7c6bb71231d24fb77`)
- **Approved Cloud Staging URL:** *None (`approvedStagingTargets: []`)*
- **Cloud Run Web Revision / Worker Revision:** **`BLOCKED`** *(no GCP project / WIF secrets configured)*
- **Post-Deploy Command Ready for Operator:**
  `node scripts/run-phase55-staging-validation.mjs --profile FULL_STAGING --url "$STAGING_APP_ORIGIN" --worker-url "$STAGING_WORKER_URL" --telemetry-url "$OBSERVABILITY_WEBHOOK_URL" --commit-sha "$GITHUB_SHA"`
