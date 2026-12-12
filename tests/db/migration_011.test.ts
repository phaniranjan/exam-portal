import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/011_question_authoring_and_versioning.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/011_question_authoring_and_versioning_rollback.sql'
);

describe('Phase 2.8 migration 011 question authoring & versioned answer keys', () => {
  it('extends question_answer_keys with version FK, allows standalone bank questions, and provides atomic authoring RPCs', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/ALTER TABLE public\.questions\s+ALTER COLUMN paper_id DROP NOT NULL/i);
    expect(sql).toMatch(/ALTER COLUMN correct_option DROP NOT NULL/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS question_version_id UUID NULL/i);
    expect(sql).toMatch(
      /CONSTRAINT fk_question_answer_keys_version_question\s+FOREIGN KEY \(question_version_id, question_id\)\s+REFERENCES public\.question_versions \(id, question_id\)/i
    );
    expect(sql).toMatch(/CONSTRAINT uq_question_answer_keys_version UNIQUE \(question_version_id\)/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_author_create_question_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_author_create_question_version_tx/i);
    expect(sql).toMatch(/FOR UPDATE/i);
    expect(sql).toMatch(/trg_question_versions_require_answer_key/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.admin_author_create_question_tx/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.admin_author_create_question_version_tx/i);

    expect(rollbackSql).toMatch(/Refusing destructive rollback/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_author_create_question_version_tx/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_author_create_question_tx/i);
  });
});
