# Phase 5.6 — Live Activation Validation Report

**Validation Command Ready:** `npm run phase55:staging:validate -- --profile FULL_STAGING --url "$STAGING_APP_ORIGIN" --worker-url "$STAGING_WORKER_URL" --telemetry-url "$STAGING_OBSERVABILITY_WEBHOOK_URL" --commit-sha "$GIT_COMMIT_SHA"`  
**Preflight Status:** **`BLOCKED`** (`npm run phase56:preflight` returned `"status": "BLOCKED"`, `"evidenceLevel": "NONE_LIVE_BLOCKED"`)  
**Live Cloud Activation Validation:** **`NOT_MEASURED`** / **`BLOCKED`**

---

## 1. Activation Suite Readiness vs. Live Measurements

| Check (`stagingActivationSuite.ts` / `stagingVerifier.ts`) | Code & Local Validation | Live Staging Observed Evidence |
| :--- | :---: | :---: |
| HTTPS origin & non-production allowlist (`approvedStagingTargets`, `approved-service-targets.json`) | **`CI_VALIDATED`** | **`BLOCKED`** *(allowlists empty `[]`)* |
| `GET /api/health` HTTP `200`, `commitSha` match, HTTP security headers & `Cache-Control: no-store` | **`CI_VALIDATED`** *(loopback)* | **`NOT_MEASURED`** |
| `GET /api/ready` HTTP `200`, `status: ready`, and `databaseReachable === true` + all config booleans | **`CI_VALIDATED`** *(loopback + negative test)* | **`NOT_MEASURED`** |
| Cross-origin CSRF rejection (`POST /api/submit-test -> 403`) & unauthenticated student/admin `401` | **`CI_VALIDATED`** *(loopback)* | **`NOT_MEASURED`** |
| Recursive secret/answer-key leakage check across all probe payloads (`responseLeakValidator.ts`) | **`CI_VALIDATED`** | **`NOT_MEASURED`** |
| Private worker OIDC authentication (`--audiences=`), `/health`, and `/ready` (`ready === true`, minimal fields) | **`CI_VALIDATED`** *(loopback + mock)* | **`NOT_MEASURED`** *(live OIDC unexecuted)* |
| External HTTPS telemetry webhook acceptance (`OBSERVABILITY_WEBHOOK_URL`) | **`CI_VALIDATED`** *(loopback only — excluded from live proof)* | **`NOT_MEASURED`** |
| Direct + ancestor IAM posture post-provision check | **`CI_VALIDATED`** | **`NOT_MEASURED`** / **`UNVERIFIED_LIMITATION`** |
