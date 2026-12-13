import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/015_student_published_mock_listing.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/015_student_published_mock_listing_rollback.sql'
);

describe('Phase 3.2.1 migration 015 student published mock listing & RLS hardening', () => {
  it('tightens test_papers RLS to require is_student_visible = true and defines SECURITY INVOKER list_published_mock_summaries()', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE POLICY "Allow public read access to published test papers"/i);
    expect(sql).toMatch(/ON public\.test_papers/i);
    expect(sql).toMatch(/USING\s*\(\s*is_published = true\s+AND\s+is_student_visible = true\s*\)/i);

    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.list_published_mock_summaries\(\)/i);
    expect(sql).toMatch(/\bSECURITY INVOKER\b/i);
    expect(sql).not.toMatch(/\bSECURITY DEFINER\b/i);
    expect(sql).toMatch(/tp\.paper_origin = 'GENERATED_MOCK'/i);
    expect(sql).toMatch(/tp\.is_published = true/i);
    expect(sql).toMatch(/tp\.is_student_visible = true/i);
    expect(sql).toMatch(/HAVING COUNT\(DISTINCT tpq\.id\) > 0/i);
    expect(sql).toMatch(/SET search_path = public, pg_temp/i);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.list_published_mock_summaries\(\) FROM PUBLIC/i
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.list_published_mock_summaries\(\) TO anon, authenticated, service_role/i
    );

    expect(sql).not.toMatch(
      /blueprint_id|prepared_by|reviewed_by|approved_by|review_notes|correct_option|question_answer_keys|explanation/i
    );

    expect(rollbackSql).toMatch(
      /DROP FUNCTION IF EXISTS public\.list_published_mock_summaries\(\)/i
    );
    expect(rollbackSql).toMatch(/USING\s*\(\s*is_published = true\s*\)/i);
  });
});
