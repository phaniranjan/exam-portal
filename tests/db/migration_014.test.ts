import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(repoRoot, 'supabase/migrations/014_mock_test_generation.sql');
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/014_mock_test_generation_rollback.sql'
);

describe('Phase 3.1 migration 014 mock test generation & option ordering', () => {
  it('defines blueprints, runs, test_paper_questions composite pinning, option-order immutability, and safe student RPCs', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS is_mock_eligible BOOLEAN NOT NULL DEFAULT true/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.mock_test_blueprints/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.test_paper_questions/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.generated_paper_runs/i);

    expect(sql).toMatch(/fk_test_paper_questions_version_question/i);
    expect(sql).toMatch(/REFERENCES public\.question_versions \(id, question_id\)/i);
    expect(sql).toMatch(/uq_test_paper_questions_logical_question UNIQUE \(paper_id, question_id\)/i);

    expect(sql).toMatch(/chk_test_papers_historical_no_shuffle/i);
    expect(sql).toMatch(/chk_test_papers_generated_mock_four_eyes/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS question_order JSONB NULL/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS question_option_orders JSONB NULL/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS question_version_id UUID NULL/i);

    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.get_published_paper_questions/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.build_attempt_question_presentation_snapshot/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_upsert_mock_blueprint_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_create_generated_mock_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_transition_generated_mock_lifecycle_tx/i);
    expect(sql).toMatch(/FOR SHARE OF tpq/i);
    expect(sql).toMatch(/FOR SHARE OF q/i);
    expect(sql).toMatch(/is_mock_eligible IS NOT TRUE/i);
    expect(sql).toMatch(/lacks an active approved current answer key/i);

    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
    expect(rollbackSql).toMatch(/Refusing destructive rollback/i);
    expect(rollbackSql).toMatch(/DROP TABLE IF EXISTS public\.mock_test_blueprints/i);
  });
});
