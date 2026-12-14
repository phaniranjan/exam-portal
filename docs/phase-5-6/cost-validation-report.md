# Phase 5.6 — Cost & Resource Guardrails Validation Report

**Billing Account & Budget Status:** **`NOT_APPROVED`** / **`BLOCKED`**  
**Actual Live Staging Spend To Date:** **`$0.00`** *(zero cloud resources provisioned)*

> **Notice:** Numbers below are pre-provisioning estimates derived from documented resource configurations (`deploy-staging.yml`, `staging-inventory.json`), **not** observed provider invoices. Recalculate against exact selected tier pricing when `OD-ARCH-01` is approved.

---

## 1. Fixed vs. Usage-Based Monthly Cost Breakdown

| Component | Type | Configuration Bound | Estimated Range (USD / mo) | Mitigation / Guardrail |
| :--- | :---: | :--- | :---: | :--- |
| **Supabase Pro Base Plan** (`ap-south-1`) | Fixed | Dedicated non-prod project | \$25.00 | Required baseline for hosted Auth, RLS, Storage, daily backups |
| **Supabase PITR Add-on** *(when enabled)* | Fixed *(opt-in)* | Continuous WAL PITR window | \$0.00 *(off)* – \$100.00 *(on)* | Enable only during PITR recovery drill windows unless 24/7 PITR required in staging |
| **Cloud Run Web** (`exam-portal-web-staging`, `asia-south1`) | Usage + min-instance floor | `1 vCPU`, `1 GiB`, `min-instances=1`, `max-instances=4` *(set `min-instances=0` when idle)* | \$4.00–\$20.00 | Enforce `max-instances=4`; drop `min-instances` to `0` outside active test windows |
| **Cloud Run Worker** (`exam-portal-ingestion-staging`, `asia-south1`) | Usage + min-instance floor | `1 vCPU`, `1 GiB`, `min-instances=1`, `max-instances=1`, `--no-cpu-throttling` | \$3.00–\$18.00 | Scale to `0` (`--min-instances=0`) when PDF ingestion queues are empty |
| **Artifact Registry + Secret Manager + Storage/Telemetry** | Usage-based | 5 pinned secrets, commit-SHA container images, private PDFs, redacted webhook alerts | \$1.00–\$6.00 | Clean old untagged OCI revisions; external sink on free/low tier |
| **Gemini API (`gemini-3.8-flash`)** | Usage-based | Dedicated staging quota key | Variable *(capped by AI quota)* | Synthetic/small-batch tests only; quota alert at billing cap |

- **Estimated Idle/Baseline Ceiling (without 24/7 PITR add-on, scaled down):** ~**\$33.00–\$69.00 / mo**.
- **Estimated Ceiling During Active PITR + Sustained Load Windows:** ~**\$133.00–\$169.00 / mo** *(supersedes the coarse Phase 5.4/5.5 range of \$33–\$162/mo by splitting `min-instances=1` vs scaled-to-zero and optional PITR add-on explicitly)*.

---

## 2. Mandatory Budget Guardrails (Before First Resource Creation)

1. Set explicit **GCP Billing Budget Alerts** at `50%`, `80%`, and `100%` of the owner-approved monthly ceiling (recommended initial ceiling: `<= $75/mo` baseline or `<= $175/mo` during PITR add-on testing).
2. Avoid always-on billing drift by keeping `max-instances=4` on Web and `max-instances=1` on Worker, and reducing `min-instances` to `0` between validation windows.
3. Enforce teardown checklist in [rollback-and-teardown-report.md](./rollback-and-teardown-report.md) immediately if staging is paused.
