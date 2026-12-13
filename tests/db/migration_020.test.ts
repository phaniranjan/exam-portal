import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/020_student_practice_sessions.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/020_student_practice_sessions_rollback.sql'
);

describe('Phase 3.3.3.3 migration 020 practice sessions & rollback', () => {
  it('defines tables, pinned version FKs, RLS, SECURITY INVOKER RPCs, freshness/priority feedback, and rollback', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.student_practice_sessions/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.student_practice_session_items/i);
    expect(sql).toMatch(/FOREIGN KEY \(question_version_id, question_id\)/i);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS uq_sps_active_per_student_subject/i);
    expect(sql).toMatch(/start_or_resume_practice_session_tx/i);
    expect(sql).toMatch(/sync_practice_session_responses_tx/i);
    expect(sql).toMatch(/finalize_practice_session_evaluation_tx/i);
    expect(sql).toMatch(/get_student_learning_plan_practice_summary/i);
    expect(sql).toMatch(/get_student_learning_plan_subject_context/i);
    expect(sql).toMatch(/clock_timestamp\(\)/i);
    expect(sql).not.toMatch(/\bSECURITY DEFINER\b/i);

    expect(rollbackSql).toMatch(/DROP TABLE IF EXISTS public\.student_practice_session_items/i);
    expect(rollbackSql).toMatch(/DROP TABLE IF EXISTS public\.student_practice_sessions/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.get_student_learning_plan_practice_summary/i);
  });
});
