-- Exam Portal — Phase 5.1 PostgreSQL 16 Telemetry & Contention Probes
-- Read-only operational diagnostic queries for staging / CI load runs.
-- Never executes DDL/DML or exposes student PII, PINs, or answer keys.

-- 1. Active Connection & Pool Saturation Snapshot (pg_stat_activity)
SELECT
  state,
  wait_event_type,
  wait_event,
  COUNT(*)::INT AS connection_count,
  ROUND(MAX(EXTRACT(EPOCH FROM (clock_timestamp() - xact_start)))::NUMERIC, 3) AS max_xact_seconds,
  ROUND(MAX(EXTRACT(EPOCH FROM (clock_timestamp() - query_start)))::NUMERIC, 3) AS max_query_seconds
FROM pg_stat_activity
WHERE datname = current_database()
GROUP BY state, wait_event_type, wait_event
ORDER BY connection_count DESC;

-- 2. Lock Wait & Blocking Tree Detection (pg_locks)
SELECT
  blocked.pid AS blocked_pid,
  blocking.pid AS blocking_pid,
  blocked.wait_event AS blocked_wait_event,
  COALESCE(rel.relname, l_blocked.locktype) AS target_relation,
  l_blocked.mode AS requested_mode,
  l_blocking.mode AS held_mode,
  ROUND(EXTRACT(EPOCH FROM (clock_timestamp() - blocked.query_start))::NUMERIC, 3) AS wait_seconds
FROM pg_stat_activity blocked
JOIN pg_locks l_blocked ON l_blocked.pid = blocked.pid AND NOT l_blocked.granted
JOIN pg_locks l_blocking
  ON l_blocking.locktype = l_blocked.locktype
 AND l_blocking.database IS NOT DISTINCT FROM l_blocked.database
 AND l_blocking.relation IS NOT DISTINCT FROM l_blocked.relation
 AND l_blocking.page IS NOT DISTINCT FROM l_blocked.page
 AND l_blocking.tuple IS NOT DISTINCT FROM l_blocked.tuple
 AND l_blocking.transactionid IS NOT DISTINCT FROM l_blocked.transactionid
 AND l_blocking.pid <> l_blocked.pid
 AND l_blocking.granted
JOIN pg_stat_activity blocking ON blocking.pid = l_blocking.pid
LEFT JOIN pg_class rel ON rel.oid = l_blocked.relation
ORDER BY wait_seconds DESC;

-- 3. Hot CBT Table Scan, Tuple Churn & Dead-Tuple Autovacuum Pressure (pg_stat_user_tables)
SELECT
  relname AS table_name,
  seq_scan,
  idx_scan,
  n_tup_ins,
  n_tup_upd,
  n_tup_hot_upd,
  n_live_tup,
  n_dead_tup,
  last_autovacuum
FROM pg_stat_user_tables
WHERE schemaname = 'public'
  AND relname IN (
    'auth_sessions',
    'student_credentials',
    'user_attempts',
    'attempt_evaluations',
    'attempt_evaluation_items',
    'student_practice_sessions',
    'student_practice_session_items',
    'test_papers',
    'question_versions',
    'question_answer_keys'
  )
ORDER BY (n_tup_upd + n_tup_ins + seq_scan) DESC;

-- 4. Database Transaction Rollback / Commit Health (pg_stat_database)
SELECT
  datname,
  numbackends,
  xact_commit,
  xact_rollback,
  deadlocks,
  conflicts,
  temp_files,
  temp_bytes
FROM pg_stat_database
WHERE datname = current_database();

-- 5. Top RPC / Statement Latency & Execution Counts when pg_stat_statements is enabled
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements') THEN
    RAISE NOTICE 'pg_stat_statements is installed; inspect top statements manually via pg_stat_statements.';
  ELSE
    RAISE NOTICE 'pg_stat_statements extension not installed in this environment (expected on bare CI postgres:16 unless shared_preload_libraries enables it).';
  END IF;
END $$;

-- 6. Post-Run Database Integrity Verification (Zero Duplicate Active Attempts or Evaluations)
SELECT
  COUNT(*)::INT AS duplicate_active_attempt_pairs
FROM (
  SELECT user_id, paper_id
  FROM public.user_attempts
  WHERE status IN ('CREATED', 'IN_PROGRESS')
  GROUP BY user_id, paper_id
  HAVING COUNT(*) > 1
) dup_attempts;

SELECT
  COUNT(*)::INT AS duplicate_current_evaluation_attempts
FROM (
  SELECT attempt_id
  FROM public.attempt_evaluations
  WHERE is_current = true
  GROUP BY attempt_id
  HAVING COUNT(*) > 1
) dup_evals;

SELECT
  COUNT(*)::INT AS duplicate_revision1_evaluation_attempts
FROM (
  SELECT attempt_id
  FROM public.attempt_evaluations
  WHERE evaluation_revision = 1
  GROUP BY attempt_id
  HAVING COUNT(*) > 1
) dup_rev1;

-- 7. Phase 5.2 Long-Running Query Threshold (>2s), Practice Integrity & Session Footprint
SELECT
  pid,
  state,
  wait_event_type,
  wait_event,
  ROUND(EXTRACT(EPOCH FROM (clock_timestamp() - query_start))::NUMERIC, 3) AS query_seconds
FROM pg_stat_activity
WHERE datname = current_database()
  AND state <> 'idle'
  AND query_start IS NOT NULL
  AND (clock_timestamp() - query_start) > interval '2 seconds'
ORDER BY query_seconds DESC;

SELECT
  COUNT(*)::INT AS duplicate_active_practice_sessions
FROM (
  SELECT user_id, exam_id, target_class, subject_id
  FROM public.student_practice_sessions
  WHERE status IN ('IN_PROGRESS', 'SUBMITTED')
  GROUP BY user_id, exam_id, target_class, subject_id
  HAVING COUNT(*) > 1
) dup_practice;

SELECT
  COUNT(*)::INT AS active_student_auth_sessions
FROM public.auth_sessions
WHERE session_kind = 'student'
  AND revoked_at IS NULL
  AND expires_at > clock_timestamp();
