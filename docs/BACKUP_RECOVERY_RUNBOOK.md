# Backup & Disaster Recovery Runbook — Exam Portal

**Owner:** Platform / Database Operations  
**Applies To:** PostgreSQL (Supabase / Self-Managed PG16+), Private PDF/Diagram Object Storage  
**Related Docs:** `docs/PHASE_5_3_PRODUCTION_READINESS_SECURITY.md`, `docs/OBSERVABILITY_AND_INCIDENT_RUNBOOK.md`

---

## 1. Recovery Objectives & Current Evidence Status

| Metric / Capability | Target (Production Exam Window) | Current Status |
| :--- | :--- | :--- |
| **Logical Dump/Restore Schema & RLS Parity** | 100% table row, RLS policy, and trigger match | **Verified in CI** (`scripts/verify-pg-recovery.sh`, `tests/db/test_phase5_3_recovery_drill.sh`) |
| **Managed Cloud Point-in-Time Recovery (PITR) RPO** | `<= 5 minutes` WAL archive window | **`BLOCKED` / `UNMEASURED`** *(pending `OD-ARCH-01` & `OD-OPS-01` cloud DB provisioning)* |
| **Managed Cloud PITR Restore RTO** | `<= 30 minutes` to healthy `/api/ready = 200` | **`BLOCKED` / `UNMEASURED`** *(cannot be measured until staging/prod DB is provisioned)* |
| **Private Object Storage Versioning (Source PDFs)** | Bucket versioning + cross-region replication enabled | **Pending Infrastructure (`OD-ARCH-01`)** |

> **Rule:** Never claim cloud PITR compliance from CI logical `pg_dump`/`pg_restore` drills alone. Logical verification confirms migration/RLS/trigger/data portability; PITR WAL replay latency must be timed against real managed cloud infrastructure before launch.

---

## 2. Executable Logical Recovery Drill (Non-Production)

Run against any non-production PostgreSQL instance (refuses database names containing `prod` or `production`):

```bash
bash scripts/verify-pg-recovery.sh \
  --host "${PG_HOST:-127.0.0.1}" \
  --user "${PGUSER:-postgres}" \
  --database "${PGDATABASE:-exam_portal_test}"
```

What the script validates automatically:
1. Captures row counts (`exams`, `test_papers`, `questions`, `question_answer_keys`, `user_attempts`, `attempt_evaluations`), `pg_policies` count, and non-internal `public` trigger count.
2. Executes `pg_dump --format=custom` into a temporary file and verifies non-zero size.
3. Restores into an isolated temporary database `${SOURCE_DB}_restore_drill_<pid>` (`TEMPLATE template0`) with `--exit-on-error`.
4. Asserts exact parity across all row counts, RLS policies, and triggers, plus executes `tests/db/test_phase5_3_rls_and_integrity.sql` on the restored database.
5. Cleans up the temporary database and dump file on `EXIT`.

---

## 3. Managed Cloud PITR Restore Procedure (Pre-Launch Drill & Incident Execution)

Once `OD-ARCH-01` / `OD-OPS-01` provisions managed PostgreSQL/Supabase with WAL archiving & PITR:

1. **Declare Freeze & Identify Recovery Target Timestamp (`UTC`):**
   - Stop worker queues (`ingestion/worker`) and set maintenance mode at ingress if corrupt writes are ongoing.
   - Determine exact `YYYY-MM-DDTHH:MM:SSZ` prior to corruption from `admin_audit_logs` / `attempt_evaluations` timestamps.
2. **Restore to Isolated Recovery Target First (Never In-Place Over Blind State):**
   - Trigger managed PITR restore to a **new branch/instance** (`exam-portal-pitr-verify-<date>`).
3. **Post-Restore Integrity Checks Before Cutover:**
   - Confirm `attempt_evaluations`, `attempt_evaluation_items`, `question_answer_keys`, `consent_records`, and `auth_sessions` integrity.
   - Verify RLS & privileges (`tests/db/test_phase5_3_rls_and_integrity.sql` inside a rolled-back transaction).
   - Verify `GET /api/ready` against the restored database returns `200` with `databaseReachable: true`.
4. **Controlled Cutover & Key/Session Hygiene:**
   - Update database connection strings in Secret Manager, recycle application instances, and keep `STUDENT_SESSION_SECRET` consistent unless incident involved secret compromise (in which case rotate secrets and revoke active `auth_sessions`).
   - Record measured restore duration (`RTO`), WAL lag (`RPO`), and verification evidence for sign-off.
