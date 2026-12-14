# Phase 5.4 — Managed Backup, PITR & Recovery Validation Report

**Logical Recovery Verification:** `CI_VALIDATED` (PostgreSQL 16 in GitHub Actions)  
**Managed Cloud PITR Backup & Restore:** `BLOCKED` / `NOT_MEASURED` *(No cloud Supabase/RDS/Cloud SQL account or staging database provisioned yet)*  
**Related Runbook:** [`docs/BACKUP_RECOVERY_RUNBOOK.md`](./BACKUP_RECOVERY_RUNBOOK.md)

---

## 1. Evidence Separation Matrix (No Conflation Rule)

| Recovery Tier | Mechanism | Status | Verified Proof | Remaining Blocker |
| :--- | :--- | :---: | :--- | :--- |
| **Tier 1: CI Logical Dump/Restore Verification** | `pg_dump --format=custom` -> `psql` restore into isolated DB (`scripts/verify-pg-recovery.sh`, `tests/db/test_phase5_3_recovery_drill.sh`) | **`CI_VALIDATED`** | Verified row parity across 6 core tables, RLS policy count, trigger count, and live re-execution of `test_phase5_3_rls_and_integrity.sql` on PG16 in CI. | Covers logical portability & schema integrity only; NOT cloud WAL replay latency. |
| **Tier 2: Provider Daily Snapshot / Logical Backups** | Managed daily automated snapshots (Supabase Pro baseline / Cloud SQL daily backup) | **`BLOCKED` / `NOT_MEASURED`** | Provider capability evaluated in [`PHASE_5_4_INFRASTRUCTURE_ARCHITECTURE_DECISION.md`](./PHASE_5_4_INFRASTRUCTURE_ARCHITECTURE_DECISION.md). | Requires live cloud staging DB provisioning (`OD-ARCH-01`, `OD-OPS-01`). |
| **Tier 3: Managed Cloud Point-in-Time Recovery (PITR)** | Continuous WAL archiving + timestamp restore into isolated recovery instance (`pitr-verify`) | **`BLOCKED` / `NOT_MEASURED`** | Recovery procedure documented in `docs/BACKUP_RECOVERY_RUNBOOK.md` Section 3. | Requires Supabase PITR add-on or Cloud SQL PITR enabled on staging/production + timed restore test (`OD-OPS-01`). |

---

## 2. Proposed Targets (Pending Live Cloud Timing)

- **Proposed RPO (MVP Exam Windows):** `<= 5 minutes` (continuous WAL archiving / managed PITR).
- **Proposed RTO (Staging/Production Recovery):** `<= 30 minutes` from incident freeze to restored DB passing `test_phase5_3_rls_and_integrity.sql` and `GET /api/ready` (`200 OK`).
- **Isolation Guarantee:** Recovery procedures strictly restore into a **new isolated target database/instance** and verify schema, RLS, `question_answer_keys` isolation, and `attempt_evaluations` before switching traffic—never overwriting active staging or production data blindly.

---

## 3. Cloud Restore Acceptance Record Template (To Be Filled Once Provisioned)

| Field | Value |
| :--- | :--- |
| Provider / Tier / Region | *UNMEASURED (`OD-ARCH-01` / `OD-OPS-01` Open)* |
| Source Instance / Restore Target | *Isolated branch/instance required* |
| Target PITR Timestamp (`UTC`) | *NOT_MEASURED* |
| Measured Restore Duration (`RTO`) | *NOT_MEASURED* |
| Verified Table/RLS/Privilege Checks | *NOT_MEASURED* |
| Overall Cloud PITR Gate Status | **`BLOCKED`** |
