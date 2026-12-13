import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/019_student_learning_priorities.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/019_student_learning_priorities_rollback.sql'
);

describe('Phase 3.3.3.1 migration 019 learning priorities RPCs & rollback', () => {
  it('defines SECURITY INVOKER RPCs with fixed search_path, strict role grants, no secret/question leaks, and clean rollback', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.get_student_learning_plan_subject_context\s*\(/i
    );
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.list_learning_plan_paper_actions\s*\(/i
    );
    expect(sql).toMatch(/\bSECURITY INVOKER\b/i);
    expect(sql).not.toMatch(/\bSECURITY DEFINER\b/i);
    expect(sql).toMatch(/SET search_path = public, pg_temp/i);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.get_student_learning_plan_subject_context\(UUID, TEXT, INT\) FROM PUBLIC, anon, authenticated;/i
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.get_student_learning_plan_subject_context\(UUID, TEXT, INT\) TO service_role;/i
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.list_learning_plan_paper_actions\(TEXT, INT\) TO authenticated, service_role;/i
    );
    expect(sql).toMatch(/lifecycle_status = 'published'/i);
    expect(sql).toMatch(/is_mock_eligible = true/i);
    expect(sql).toMatch(/JOIN\s+public\.question_answer_keys\s+qak/i);
    expect(sql).toMatch(/qak\.is_current = true/i);
    expect(sql).not.toMatch(/DISTINCT ON\s*\(\s*qv\.question_id\s*\)/i);
    expect(sql).not.toMatch(/regexp_replace\s*\(\s*btrim\s*\(\s*q\.section\s*\)/i);
    expect(sql).toMatch(/idx_test_paper_questions_paper_subj/i);
    expect(sql).not.toMatch(/\bcorrect_option\b|\bexplanation\b|\bquestion_text\b/i);

    expect(rollbackSql).toMatch(
      /DROP FUNCTION IF EXISTS public\.list_learning_plan_paper_actions\(/i
    );
    expect(rollbackSql).toMatch(
      /DROP FUNCTION IF EXISTS public\.get_student_learning_plan_subject_context\(/i
    );
  });
});
