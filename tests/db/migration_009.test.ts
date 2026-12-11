import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(repoRoot, 'supabase/migrations/009_bookmarked_questions.sql');
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/009_bookmarked_questions_rollback.sql'
);

describe('Phase 2.6 migration 009 bookmarked_questions schema & RLS', () => {
  it('defines student-specific bookmarked_questions with immutability, student-profile check, and Stage B RLS', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.bookmarked_questions/i);
    expect(sql).toMatch(/REFERENCES public\.profiles\(id\) ON DELETE CASCADE/i);
    expect(sql).toMatch(/REFERENCES public\.questions\(id\) ON DELETE RESTRICT/i);
    expect(sql).toMatch(/UNIQUE\s*\(\s*user_id\s*,\s*question_id\s*\)/i);
    expect(sql).toMatch(/account_type\s+IS\s+DISTINCT\s+FROM\s+'student'/i);
    expect(sql).toMatch(/ALTER TABLE public\.bookmarked_questions ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(
      /REVOKE ALL ON public\.bookmarked_questions FROM PUBLIC, anon, authenticated/i
    );
    expect(sql).toMatch(/GRANT SELECT ON public\.bookmarked_questions TO authenticated/i);
    expect(sql).toMatch(/GRANT ALL ON public\.bookmarked_questions TO service_role/i);
    expect(sql).toMatch(/auth\.uid\(\)\s+IS\s+NOT\s+NULL\s+AND\s+auth\.uid\(\)\s*=\s*user_id/i);
    expect(sql).toMatch(/SET search_path = public, pg_temp/i);
    expect(rollbackSql).toMatch(/Refusing destructive rollback/i);
    expect(rollbackSql).toMatch(/DROP TABLE IF EXISTS public\.bookmarked_questions/i);
  });
});
