# Phase 5.6 — Gate & Decision Register

> Engineering automation and local/CI contract tests remain strictly separated from live cloud evidence. Zero cloud gates are marked `LIVE_VALIDATED` or `MEASURED`.

| Gate ID | Description | Engineering / CI Evidence | Cloud / External Evidence | Status | Required Action to Unblock |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **OD-ARCH-01** | Cloud Provider, Billing, Region (`asia-south1` / `ap-south-1`), Budget & Worker Shared-Key Approval | `IMPLEMENTED` / `CI_VALIDATED` (`provision-staging.sh`, `phase56Preflight.ts`) | None (`total_count: 0` GitHub envs, no CLIs/accounts) | **`BLOCKED`** | Approve GCP project, monthly budget ceiling & alert, Supabase Pro project, and temporary worker secret exception (or S3 follow-up). |
| **OD-OPS-01** | Managed Cloud PITR, External Telemetry Collector & On-Call Escalation | `CI_VALIDATED` (`verify-pg-recovery.sh`, webhook tests, runbooks) | **`NOT_MEASURED`** | **`BLOCKED`** | Configure `OBSERVABILITY_WEBHOOK_URL` (`approvedTelemetryTargets`), enable PITR add-on, run isolated PITR restore drill. |
| **OD-TEST-01** | Live `100`-VU Staging Performance Baseline | `CI_VALIDATED` *(k6 + liveRunner orchestration only)* | **`NOT_MEASURED`** | **`BLOCKED`** | Complete Phase 5.6 live staging activation first, then execute `baseline_100`. |
| **OD-TEST-02** | Live `500`-VU MVP Acceptance & Approved Staging Origins | `CI_VALIDATED` (`approved-targets.json` + `approved-service-targets.json` empty `[]`) | **`NOT_MEASURED`** | **`BLOCKED`** | Register approved staging web/worker/DB targets via reviewed PR; pass `100`-VU baseline before `500`-VU run. |
| **OD-SEC-01** | Live Endpoint Security, Full IAM Posture (incl. Org/Folder Ancestry) & Pen-Test | `CI_VALIDATED` (`gcpIamAudit.ts`, `verify:bundle`, PG16 RLS, `@smoke`) | **`NOT_APPROVED`** (`ancestorAuditStatus: UNVERIFIED_LIMITATION`) | **`NOT_APPROVED`** | Execute live `npm run phase55:staging:validate`, inspect live project + org/folder IAM, complete independent security review. |
| **OD-PRD-01** | Production Launch, Statutory DPDP Parental Consent & Closed Pilot | Technical controls `CI_VALIDATED` | **`NOT_APPROVED`** | **`NOT_APPROVED`** | Out of scope for Phase 5.6; requires all staging, load, PITR, content (`Phase 4`), and legal gates closed. |
