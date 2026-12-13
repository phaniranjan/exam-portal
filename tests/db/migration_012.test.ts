import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const migrationPath = path.join(
  repoRoot,
  'supabase/migrations/012_historical_paper_management.sql'
);
const rollbackPath = path.join(
  repoRoot,
  'supabase/rollbacks/012_historical_paper_management_rollback.sql'
);

describe('Phase 2.9 migration 012 historical paper management & provenance', () => {
  it('extends test_papers with historical metadata, lifecycle state machine, duplicate index, and atomic RPCs', () => {
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);

    const sql = readFileSync(migrationPath, 'utf8');
    const rollbackSql = readFileSync(rollbackPath, 'utf8');

    expect(sql).toMatch(/ALTER TABLE public\.test_papers/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS paper_origin TEXT NULL/i);
    expect(sql).toMatch(/ALTER COLUMN paper_origin DROP DEFAULT/i);
    expect(sql).toMatch(/ALTER COLUMN paper_origin SET NOT NULL/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS session_label TEXT NULL/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS paper_set_code TEXT NULL/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS language_code TEXT NOT NULL/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS official_source TEXT NULL/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS source_checksum_sha256 TEXT NULL/i);
    expect(sql).toMatch(/chk_test_papers_published_sync/i);
    expect(sql).toMatch(/chk_test_papers_four_eyes/i);
    expect(sql).toMatch(/uq_test_papers_historical_identity/i);
    expect(sql).toMatch(/uq_test_papers_source_checksum/i);
    expect(sql).toMatch(/guard_test_papers_lifecycle/i);
    expect(sql).toMatch(/OLD\.paper_origin\s*=\s*'HISTORICAL_OFFICIAL'/i);
    expect(sql).toMatch(/k\.question_version_id\s*=\s*v_expected_qv_id/i);
    expect(sql).toMatch(/FROM public\.question_versions qv\s+WHERE qv\.question_id = v_linked_q\.id[\s\S]*?FOR SHARE/i);
    expect(sql).toMatch(/FROM public\.question_answer_keys k\s+WHERE k\.question_id = v_linked_q\.id[\s\S]*?FOR SHARE/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_create_historical_paper_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_update_historical_paper_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_transition_historical_paper_lifecycle_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_link_question_to_historical_paper_tx/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_list_historical_papers_tx/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.admin_create_historical_paper_tx/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.admin_list_historical_papers_tx/i);

    expect(rollbackSql).toMatch(/Refusing destructive rollback/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_list_historical_papers_tx/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_link_question_to_historical_paper_tx/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_transition_historical_paper_lifecycle_tx/i);
  });
});
