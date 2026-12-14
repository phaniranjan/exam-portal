# Phase 5.6 — Staging Deployment Report

**Deployment Workflow Status:** `CI_VALIDATED` ([`.github/workflows/deploy-staging.yml`](../../.github/workflows/deploy-staging.yml), [`scripts/resolve-deploy-commit.sh`](../../scripts/resolve-deploy-commit.sh))  
**Live Cloud Deployment Status:** **`BLOCKED`** *(no GitHub `staging` environment, WIF secrets, or provisioned GCP project available)*

---

## 1. Deployment Contract Verification

| Deployment Stage | Verification Mechanism | Status | Cloud Execution Status |
| :--- | :--- | :---: | :---: |
| Checked-out commit traceability (`git rev-parse HEAD` -> `commit_sha` / `short_sha`) | Branch + explicit detached-HEAD SHA tests (`phase55StagingActivation.test.ts`) | **`CI_VALIDATED`** | **`BLOCKED`** |
| Fail-closed config (`APP_ENV=staging`, `ALLOW_UNAUTHENTICATED_DEMO=false`, proxy `none`) | `validate-staging-env.mjs`, `runtimeConfig.test.ts` | **`CI_VALIDATED`** | **`BLOCKED`** |
| Container builds & client secret scan (`NEXT_OUTPUT_MODE=standalone`, `verify:bundle`) | Local `next build` + `verify-bundle-security.mjs` | **`CI_VALIDATED`** | **`BLOCKED`** *(OCI registry push awaits GCP)* |
| Routine CI deploy using service-level `roles/run.developer` (zero `setIamPolicy` in CI) | `phase54InfraContract.test.ts`, `phase55StagingActivation.test.ts` | **`CI_VALIDATED`** | **`BLOCKED`** |
| Private worker runtime SA + `roles/run.invoker` verify-only check + OIDC probe token | `bind-staging-worker-invoker.sh --verify-only`, mock `gcloud` tests | **`CI_VALIDATED`** | **`BLOCKED`** *(live OIDC exchange unexecuted)* |
| Artifact traceability & validation JSON upload (`staging-deployment-traceability.json`) | Workflow contract tests | **`CI_VALIDATED`** | **`BLOCKED`** |

---

## 2. Deployed Staging Environment Metadata

- **Target Cloud Run Web URL:** *None deployed (`approvedStagingTargets: []`)*
- **Target Cloud Run Worker URL:** *None deployed (`approvedWorkerTargets: []`)*
- **Deployed Commit SHA on Live Cloud Run:** **`NOT_MEASURED`** *(awaiting owner activation and `.github/workflows/deploy-staging.yml` dispatch)*
