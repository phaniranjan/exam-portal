import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PUBLIC_QUESTION_COLUMNS } from '@/src/application/dto/exam';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/004_stage_b_privilege_lockdown.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/004_stage_b_privilege_lockdown_rollback.sql'
);

describe('Phase 1 Stage B privilege lockdown migration 004', () => {
  it('revokes table-level SELECT on questions and grants only PUBLIC_QUESTION_COLUMNS to anon/authenticated', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/REVOKE ALL ON public\.questions FROM PUBLIC,\s*anon,\s*authenticated/i);

    const publicCols = PUBLIC_QUESTION_COLUMNS.split(',').map((c) => c.trim());
    for (const col of publicCols) {
      expect(sql).toContain(col);
    }
    expect(sql).toMatch(/ON public\.questions TO anon,\s*authenticated/i);

    // Must not grant answer-key columns on public.questions
    expect(sql).not.toMatch(/GRANT SELECT\s*\([^)]*correct_option[^)]*\)\s*ON public\.questions/i);
    expect(sql).not.toMatch(/GRANT SELECT\s*\([^)]*explanation[^)]*\)\s*ON public\.questions/i);

    // Remove transitional guest user_attempts insert/update policies and direct mutations
    expect(sql).toMatch(/DROP POLICY IF EXISTS\s*"Allow candidates to insert attempts"\s*ON public\.user_attempts/i);
    expect(sql).toMatch(/DROP POLICY IF EXISTS\s*"Allow candidates to update their own attempts"\s*ON public\.user_attempts/i);
    expect(sql).toMatch(/REVOKE INSERT,\s*UPDATE,\s*DELETE ON public\.user_attempts FROM PUBLIC,\s*anon,\s*authenticated/i);
    expect(sql).toMatch(/REVOKE SELECT ON public\.user_attempts FROM PUBLIC,\s*anon/i);
    expect(sql).toMatch(/GRANT SELECT ON public\.user_attempts TO authenticated/i);

    // Rollback restores Stage A compatibility
    expect(rollbackSql).toMatch(/GRANT SELECT ON public\.questions TO anon,\s*authenticated/i);
    expect(rollbackSql).toMatch(/CREATE POLICY\s*"Allow candidates to insert attempts"/i);
    expect(rollbackSql).toMatch(/CREATE POLICY\s*"Allow candidates to update their own attempts"/i);
  });
});
