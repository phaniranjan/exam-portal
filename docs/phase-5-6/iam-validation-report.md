# Phase 5.6 — Operational Security & IAM Validation Report

**IAM Policy Evaluator & Audit CLI:** `CI_VALIDATED` ([`gcpIamAudit.ts`](../../src/infrastructure/deployment/gcpIamAudit.ts), [`audit-staging-iam.mjs`](../../scripts/audit-staging-iam.mjs), [`phase56LiveActivationReadiness.test.ts`](../../tests/infrastructure/phase56LiveActivationReadiness.test.ts))  
**Live GCP IAM Audit Result:** **`BLOCKED`** / **`UNVERIFIED_LIMITATION`** *(no GCP project provisioned yet)*

---

## 1. Three-Layer GCP IAM Audit Architecture

1. **Direct Project-Level Policy (`input.projectPolicy`) — Deny-by-Default:**
   - Only (a) exact unconditional Google-managed service-agent tuples enabled by `provision-staging.sh` (`roles/run.serviceAgent` <-> `serverless-robot-prod`, `roles/artifactregistry.serviceAgent` <-> `gcp-sa-artifactregistry`, `roles/secretmanager.serviceAgent` <-> `gcp-sa-secretmanager`, `roles/editor` <-> `@cloudservices.gserviceaccount.com`) and (b) unconditional `roles/owner` for explicitly allowlisted human/group principals in `approvedProjectAdmins` (`--approved-admin` / `STAGING_APPROVED_PROJECT_ADMINS`) are permitted.
   - Rejects every other project-level role (`roles/compute.admin`, `roles/storage.admin`, `roles/container.admin`, `roles/serviceusage.serviceUsageAdmin`, `roles/editor`, `roles/viewer`, custom roles, inherited `roles/run.developer`, `roles/secretmanager.*`, conditional bindings, public principals, and staging service accounts).
2. **Resource-Level Policies:**
   - **Artifact Registry (`exam-portal-staging`):** `roles/artifactregistry.writer` strictly for `exam-portal-staging-deployer`; zero public access.
   - **Service Accounts (`deployer`, `web-rt`, `worker-rt`):** `deployer` WIF bound strictly to exact `principalSet://.../attribute.repo_env/<repo>:staging` (`roles/iam.workloadIdentityUser`, which includes `iam.serviceAccounts.getOpenIdToken`, with zero `roles/iam.serviceAccountTokenCreator`); `web-rt` and `worker-rt` impersonable via `roles/iam.serviceAccountUser` strictly by `deployer`.
   - **Secret Manager Secrets:** Web-only secrets restricted to `web-rt`; Worker-only secrets restricted to `worker-rt`; `staging-supabase-service-role-key` shared temporarily only by `web-rt` and `worker-rt` (documented exception).
   - **Cloud Run Services:** `exam-portal-web-staging` (`allUsers` invoker + `deployer` service-level `roles/run.developer`); `exam-portal-ingestion-staging` (`deployer` invoker + `deployer` service-level `roles/run.developer`; zero public access).
3. **Organization & Folder Ancestor Inheritance (`ancestorAuditStatus`):**
   - `auditStagingIamPosture()` accepts inspected `ancestorPolicies` (`{ resource, inspectable, policy }`).
   - Returns **`INSPECTED_FAIL`** on inherited public/broad/staging grants (`roles/owner`, `roles/editor`, `roles/secretmanager.*`, `roles/run.*`, `roles/artifactregistry.*`, `roles/iam.*`, `roles/resourcemanager.*`), **`INSPECTED_PASS`** only when all ancestor policies are inspectable and clean, and **`UNVERIFIED_LIMITATION`** whenever ancestor policies cannot be inspected (preventing false verification claims).
   - **Important Security Boundary:** **`UNVERIFIED_LIMITATION` is NOT equivalent to an IAM security pass.** Local Vitest coverage establishes evaluator behavior only—not the actual GCP hierarchy posture. Before live activation, organization and folder ancestor policies **must** be inspected wherever the account permits, and any remaining uninspectable scope **must** be explicitly recorded in the security sign-off.

---

## 2. Live Verification Checklist (Pending Cloud Account Access)

| Control Check | Local / Mock Validation | Live Cloud IAM Status |
| :--- | :---: | :---: |
| Explicit `approvedProjectAdmins` only on `roles/owner` | **`CI_VALIDATED`** | **`BLOCKED`** |
| Deny-by-default direct project IAM & exact service-agent tuples | **`CI_VALIDATED`** | **`BLOCKED`** |
| Organization / Folder ancestor IAM inheritance | **`CI_VALIDATED`** *(evaluator tested)* | **`NOT_MEASURED`** / **`UNVERIFIED_LIMITATION`** |
| Secret separation & conditional binding rejection | **`CI_VALIDATED`** | **`BLOCKED`** |
| Private worker `roles/run.invoker` + WIF OIDC exchange | **`CI_VALIDATED`** *(mock `gcloud`)* | **`NOT_MEASURED`** |
