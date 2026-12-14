# Phase 5.5 — Managed Database Backup, PITR & Recovery Validation Report

**CI Logical `pg_dump` / `pg_restore` Drill:** `CI_VALIDATED` ([`scripts/verify-pg-recovery.sh`](../../scripts/verify-pg-recovery.sh), [`tests/db/test_phase5_3_recovery_drill.sh`](../../tests/db/test_phase5_3_recovery_drill.sh))  
**Managed Cloud Provider Backups & PITR Restore:** **`BLOCKED`** / **`NOT_MEASURED`**

---

## 1. Recovery Evidence Matrix

| Capability | Status | Evidence / Blocker |
| :--- | :---: | :--- |
| Automated CI logical dump/restore parity + restored RLS/trigger enforcement | **`CI_VALIDATED`** | Verified against PG16 in GitHub Actions (`attempt_evaluations`, `exams`, `questions`, `question_answer_keys`, `user_attempts`, `pg_policies`, triggers, and `test_phase5_3_rls_and_integrity.sql`). |
| Provider backup schedule, retention & continuous WAL PITR availability check | **`BLOCKED`** | No Supabase Pro staging project provisioned yet (`OD-ARCH-01`, `OD-OPS-01`). Baseline Supabase Pro provides daily logical backups only; PITR (`<= 5 min` RPO target) requires enabling the Supabase PITR add-on or Cloud SQL managed PITR. |
| Isolated PITR restore drill (`RPO` / `RTO` timing + `schema_migrations` + RLS + app `/api/ready` parity) | **`NOT_MEASURED`** | Cannot measure until managed PITR instance is provisioned and restored to an isolated target DB (`pitr-verify`). |

---

## 2. Proposed Targets & Operator Verification Steps (When Provisioned)

- **Proposed RPO:** `<= 5 minutes` (requires continuous WAL archiving / PITR add-on).
- **Proposed RTO:** `<= 30 minutes` to healthy `/api/ready = 200` on isolated recovery database.
- **Safety Rule:** Never run destructive restore exercises on the active staging DB; restore exclusively to a separate project/branch, verify `public.schema_migrations` count (`>= 24`), execute `test_phase5_3_rls_and_integrity.sql` inside a rolled-back transaction, and probe `GET /api/ready`.
