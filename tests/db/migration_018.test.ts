import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/018_student_subject_analytics.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/018_student_subject_analytics_rollback.sql'
);

describe('Phase 3.3.2 migration 018 student subject analytics SQL RPCs & indexes', () => {
  it('defines SECURITY INVOKER subject analytics RPCs with fixed search_path, provenance joins, and rollback', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.get_student_subject_analytics_summary\s*\(/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.get_student_subject_trends\s*\(/i);
    expect(sql).toMatch(/\bSECURITY INVOKER\b/i);
    expect(sql).not.toMatch(/\bSECURITY DEFINER\b/i);
    expect(sql).toMatch(/SET search_path = public, pg_temp/i);
    expect(sql).toMatch(/TO authenticated, service_role/i);
    expect(sql).toMatch(/attempt_evaluation_items/i);
    expect(sql).toMatch(/question_versions/i);
    expect(sql).toMatch(/SEED_IMPORT/);
    expect(sql).toMatch(/legacy:unattributed/);
    expect(sql).toMatch(/Legacy \/ Unattributed Subject/);
    expect(sql).toMatch(/idx_attempt_eval_items_eval_qv/i);
    expect(sql).not.toMatch(/question_answer_keys|correct_option|explanation/i);

    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.get_student_subject_trends\(/i);
    expect(rollbackSql).toMatch(
      /DROP FUNCTION IF EXISTS public\.get_student_subject_analytics_summary\(/i
    );
    expect(rollbackSql).toMatch(/DROP INDEX IF EXISTS public\.idx_attempt_eval_items_eval_qv/i);
  });
});
