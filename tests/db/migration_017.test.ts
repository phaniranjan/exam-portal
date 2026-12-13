import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/017_student_performance_summary.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/017_student_performance_summary_rollback.sql'
);

describe('Phase 3.3.1 migration 017 student performance summary SQL aggregation & indexes', () => {
  it('defines SECURITY INVOKER get_student_performance_summary() with fixed search_path, RLS compliance, and targeted indexes', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.get_student_performance_summary\s*\(/i);
    expect(sql).toMatch(/\bSECURITY INVOKER\b/i);
    expect(sql).not.toMatch(/\bSECURITY DEFINER\b/i);
    expect(sql).toMatch(/SET search_path = public, pg_temp/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.get_student_performance_summary\(/i);
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.get_student_performance_summary\([\s\S]*?TO authenticated, service_role/i
    );
    expect(sql).toMatch(/attempt_evaluations/i);
    expect(sql).toMatch(/attempt_evaluation_items/i);
    expect(sql).toMatch(/is_current = true/i);
    expect(sql).toMatch(/idx_user_attempts_user_status_submitted/i);
    expect(sql).toMatch(/idx_attempt_evaluation_items_eval_status/i);
    expect(sql).toMatch(/idx_exams_slug_lower/i);
    expect(sql).toMatch(/idx_test_papers_target_class_id/i);
    expect(sql).not.toMatch(/question_answer_keys|correct_option|explanation/i);

    expect(rollbackSql).toMatch(
      /DROP FUNCTION IF EXISTS public\.get_student_performance_summary\(/i
    );
    expect(rollbackSql).toMatch(/DROP INDEX IF EXISTS public\.idx_user_attempts_user_status_submitted/i);
    expect(rollbackSql).toMatch(/DROP INDEX IF EXISTS public\.idx_attempt_evaluation_items_eval_status/i);
    expect(rollbackSql).toMatch(/DROP INDEX IF EXISTS public\.idx_exams_slug_lower/i);
    expect(rollbackSql).toMatch(/DROP INDEX IF EXISTS public\.idx_test_papers_target_class_id/i);
  });
});
