import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/021_unified_student_analytics.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/021_unified_student_analytics_rollback.sql'
);

describe('Phase 3.3.4.1 migration 021 unified student analytics & rollback', () => {
  it('defines read-only SECURITY INVOKER UNION ALL RPCs restricted to service_role and guarded rollback', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/get_student_unified_analytics_summary/i);
    expect(sql).toMatch(/list_student_unified_activity_history/i);
    expect(sql).toMatch(/get_student_unified_subject_trends/i);
    expect(sql).toMatch(/p_activity_kind\s+TEXT\s+DEFAULT\s+'ALL'/i);
    expect(sql).toMatch(/v_activity_filter\s+IN\s*\('ALL',\s*'MOCK_ONLY'\)/i);
    expect(sql).toMatch(/UNION ALL/i);
    expect(sql).toMatch(/u\.evaluated_at DESC,\s*u\.activity_kind ASC,\s*u\.id ASC/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.get_student_unified_analytics_summary[\s\S]*FROM PUBLIC, anon, authenticated/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.list_student_unified_activity_history[\s\S]*FROM PUBLIC, anon, authenticated/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.get_student_unified_subject_trends[\s\S]*FROM PUBLIC, anon, authenticated/i);
    expect(sql).not.toMatch(/\bSECURITY DEFINER\b/i);
    expect(sql).not.toMatch(/\bquestion_answer_keys\b/i);

    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.get_student_unified_analytics_summary/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.list_student_unified_activity_history/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.get_student_unified_subject_trends\(UUID,\s*TEXT,\s*INT,\s*TEXT,\s*TIMESTAMPTZ,\s*TIMESTAMPTZ,\s*INT\)/i);
  });
});
