import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/008_published_paper_summaries.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/008_published_paper_summaries_rollback.sql'
);

describe('Phase 2.5 / P2 migration 008 published paper summary RPC', () => {
  it('defines database-side published paper question count aggregation without answer-key access', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.list_published_paper_summaries\(\)/i);
    expect(sql).toMatch(/COUNT\(q\.id\)::INT AS question_count/i);
    expect(sql).toMatch(/WHERE tp\.is_published = true/i);
    expect(sql).toMatch(/GROUP BY\s+tp\.id/i);
    expect(sql).toMatch(/SET search_path = public, pg_temp/i);
    expect(sql).not.toMatch(/correct_option|question_answer_keys|explanation/i);
    expect(rollbackSql).toMatch(
      /DROP FUNCTION IF EXISTS public\.list_published_paper_summaries\(\)/i
    );
  });
});
